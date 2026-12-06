import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import type { OrderCancellationCode } from '@foodwaste/shared';
import { Model, Types } from 'mongoose';

import {
  EstablishmentSubscriptionExpiredEvent,
  EstablishmentTrialExpiringSoonEvent,
  EstablishmentTrialExpiredEvent,
  STORE_PLAN_EVENTS,
} from '../../common/events/admin-establishment.events';
import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CacheService } from '../../common/services/cache.service';
import { CronLockService } from '../../common/services/cron-lock.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import {
  Establishment,
  EstablishmentDocument,
  EstablishmentStatus,
  type TradingStop,
} from '../../establishments/schemas/establishment.schema';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { forgetStoreReads } from '../../establishments/utils/forget-store-reads.util';
import { ADMIN_STOP_STATUSES } from '../../establishments/utils/store-trading.util';
import { StoreStopService } from '../services/store-stop.service';

const EXPIRING_SOON_WINDOW_DAYS = 2;
const EXPIRING_SOON_WINDOW_MS = EXPIRING_SOON_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/**
 * Scanner that enforces the merchant free trial and the paid periods.
 *
 * Runs at 00:00 Africa/Tunis, the moment trials end (`trialEndAtTunisMidnight`),
 * and its stopping part again every 10 minutes (`STORE_STOP_SWEEP`), so a
 * missed or failed midnight run, or a paid period ending in the day, is caught
 * within minutes. Order creation and publishing read the clock themselves, so
 * the cut is exact either way; this cleans up.
 *
 * Responsibilities:
 *  1. Warn merchants whose trial ends within 2 days (fires once per establishment,
 *     gated by `trialExpiringNotifiedAt`). Midnight run only.
 *  2. Stop stores whose trial or paid period ended: `subscriptionStatus='suspended'`,
 *     the stop recorded and settled by StoreStopService (offers withdrawn, open
 *     orders cancelled and refunded, customers told), and a domain event for
 *     the owner's notice.
 *  3. Record a stop on any store stopped with none (StoreStopService.recordMissingStops),
 *     settle any stop left unsettled (settlePending), and tell every owed
 *     customer and driver notice, whatever became of its stop (tellPendingNotices).
 *
 * Mongo is the source of truth for *when* the trial ends; the event bus is the
 * transport for *what happens next*. This keeps 60-day schedules out of any
 * queue and keeps the reaction pipeline consistent with every other domain
 * event in the codebase.
 */
@Injectable()
export class TrialExpiryTask {
  private readonly logger = new Logger(TrialExpiryTask.name);

  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly eventBus: EventBusService,
    private readonly cronLock: CronLockService,
    private readonly cacheService: CacheService,
    private readonly storeStop: StoreStopService,
    private readonly storePages: StorePageRevalidationService,
  ) {}

  /**
   * Locked: each expiry emits a domain event, so an unlocked run on N replicas
   * would send merchants N suspension notices for the same trial.
   */
  @Cron('0 0 * * *', { name: 'trial-expiry-scan', timeZone: 'Africa/Tunis' })
  async handleTrialExpiryScan(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.TRIAL_EXPIRY, CronLockTtl.HEAVY, async () => {
      await this.runTrialExpiryScan(true);
    });
  }

  /**
   * The stopping part, every 10 minutes (no warnings). Its own lock: a run
   * overlapping the daily scan is safe, since each store is stopped by one
   * compare-and-set and settling is idempotent.
   */
  @Cron(CronSchedule.STORE_STOP_SWEEP, { name: 'store-stop-sweep' })
  async handleStoreStopSweep(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.STORE_STOP_SWEEP, CronLockTtl.HEAVY, async () => {
      await this.runTrialExpiryScan(false);
    });
  }

  private async runTrialExpiryScan(withWarnings: boolean): Promise<void> {
    // Each step on its own: a failed warning never keeps a store trading.
    const steps: Array<[string, () => Promise<unknown>]> = [
      ...(withWarnings
        ? ([
            [
              'expiring-soon warnings',
              async () => {
                await this.notifyExpiringSoon();
              },
            ],
          ] as Array<[string, () => Promise<unknown>]>)
        : []),
      [
        'expired trials',
        async () => {
          await this.suspendExpiredTrials();
        },
      ],
      [
        'expired subscriptions',
        async () => {
          await this.suspendExpiredSubscriptions();
        },
      ],
      [
        'stopped stores with no stop recorded',
        async () => {
          await this.storeStop.recordMissingStops();
        },
      ],
      [
        'unsettled stops',
        async () => {
          await this.storeStop.settlePending();
        },
      ],
      [
        'owed customer and driver notices',
        async () => {
          await this.storeStop.tellPendingNotices();
        },
      ],
    ];
    for (const [label, step] of steps) {
      try {
        await step();
      } catch (error) {
        this.logger.error(
          `Trial-expiry scan: ${label} failed: ${(error as Error).message}`,
          (error as Error).stack,
        );
      }
    }
  }

  /**
   * Fires `establishment.trial.expiring_soon` events for merchants whose trial
   * ends in the next 2 days and who have not yet been notified.
   * Sets `trialExpiringNotifiedAt` atomically to prevent duplicate warnings.
   */
  private async notifyExpiringSoon(): Promise<void> {
    const now = new Date();
    const windowEnd = new Date(now.getTime() + EXPIRING_SOON_WINDOW_MS);

    const candidates = await this.establishmentModel
      .find({
        subscriptionStatus: 'trial',
        status: EstablishmentStatus.ACTIVE,
        trialEndsAt: { $gte: now, $lte: windowEnd },
        trialExpiringNotifiedAt: { $exists: false },
      })
      .populate('ownerId', '_id email firstName lastName')
      .select('name ownerId trialEndsAt')
      .exec();

    if (candidates.length === 0) {
      this.logger.log('No merchants to warn about upcoming trial expiry');
      return;
    }

    this.logger.log(`Found ${candidates.length} merchants with trial expiring within 2 days`);

    for (const establishment of candidates) {
      const trialEndsAt = establishment.trialEndsAt;
      if (!trialEndsAt) {
        continue;
      }

      const daysRemaining = Math.max(
        0,
        Math.ceil((trialEndsAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)),
      );

      // Atomically mark as notified *before* emitting so a crash mid-batch
      // cannot cause duplicate warnings on the next run.
      const marked = await this.establishmentModel
        .findOneAndUpdate(
          {
            _id: establishment._id,
            trialExpiringNotifiedAt: { $exists: false },
          },
          { $set: { trialExpiringNotifiedAt: now } },
          { new: true },
        )
        .exec();

      if (!marked) {
        continue;
      }

      const ownerId = this.extractOwnerId(establishment.ownerId);

      await this.eventBus.emit(
        STORE_PLAN_EVENTS.trialExpiringSoon,
        new EstablishmentTrialExpiringSoonEvent(
          establishment._id.toString(),
          establishment.name,
          ownerId,
          trialEndsAt,
          daysRemaining,
        ),
      );

      this.logger.log(
        `Emitted expiring_soon event for establishment ${establishment._id.toString()} (${daysRemaining}d remaining)`,
      );
    }
  }

  /**
   * Stops every store whose trial ended (`trialEndsAt <= now`): one
   * compare-and-set per store flips it to `suspended` and records the stop
   * (`TRIAL_EXPIRED`, cancel the open orders) in the same write, so a store
   * is stopped, and its owner told, once however many runs overlap. The stop
   * is then settled (offers withdrawn, orders cancelled, customers told; a
   * settle that fails is finished by the sweep), and only then is the owner
   * told, so the notice never arrives while the store's orders are still open.
   */
  private async suspendExpiredTrials(): Promise<void> {
    const now = new Date();
    const expired = await this.establishmentModel
      .find({ subscriptionStatus: 'trial', trialEndsAt: { $lte: now } })
      .populate('ownerId', '_id email firstName lastName')
      .select('name ownerId trialEndsAt')
      .exec();

    if (expired.length === 0) {
      this.logger.log('No expired trials to suspend');
      return;
    }
    this.logger.log(`Found ${expired.length} expired trials — suspending`);

    for (const establishment of expired) {
      const trialEndedAt = establishment.trialEndsAt ?? now;
      const inForce = await this.stopStore(
        establishment._id,
        { subscriptionStatus: 'trial', trialEndsAt: { $lte: now } },
        { code: 'TRIAL_EXPIRED', at: trialEndedAt, cancelOpenOrders: true },
      );
      if (!inForce) {
        continue;
      }
      await this.storeStop.settleSafely(establishment._id.toString());
      await this.eventBus.emit(
        STORE_PLAN_EVENTS.trialExpired,
        new EstablishmentTrialExpiredEvent(
          establishment._id.toString(),
          establishment.name,
          this.extractOwnerId(establishment.ownerId),
          trialEndedAt,
          inForce.cancelOpenOrders,
        ),
      );
      this.logger.log(`Emitted expired event for establishment ${establishment._id.toString()}`);
    }
  }

  /**
   * Stops paid subscriptions that have expired, the same way
   * (`SUBSCRIPTION_EXPIRED`): settled first, then the owner told.
   */
  private async suspendExpiredSubscriptions(): Promise<void> {
    const now = new Date();

    /*
     * A paid subscription with no `subscriptionExpiresAt` used to be invisible
     * here — `$lt` never matches a missing field — so it ran forever. Every paid
     * establishment in production was in that state, granted by the admin
     * `markAsPaid` path which set the status and no period.
     *
     * That path now writes a real expiry, and the backfill migration
     * (scripts/migrations/backfill-subscription-expiry.ts) repaired the existing
     * documents. This arm is the guard that keeps the state from coming back: a
     * subscription whose end date cannot be read is not one we can honour.
     */
    const lapsed = {
      subscriptionStatus: 'paid',
      $or: [{ subscriptionExpiresAt: { $lte: now } }, { subscriptionExpiresAt: null }],
    };
    const expired = await this.establishmentModel
      .find(lapsed)
      .populate('ownerId', '_id email firstName lastName')
      .select('name ownerId subscriptionExpiresAt')
      .exec();

    if (expired.length === 0) {
      this.logger.log('No expired paid subscriptions to suspend');
      return;
    }
    this.logger.log(`Found ${expired.length} expired paid subscriptions — suspending`);

    for (const establishment of expired) {
      const expiredAt = establishment.subscriptionExpiresAt ?? now;
      const inForce = await this.stopStore(establishment._id, lapsed, {
        code: 'SUBSCRIPTION_EXPIRED',
        at: expiredAt,
        cancelOpenOrders: true,
      });
      if (!inForce) {
        continue;
      }
      await this.storeStop.settleSafely(establishment._id.toString());
      await this.eventBus.emit(
        STORE_PLAN_EVENTS.subscriptionExpired,
        new EstablishmentSubscriptionExpiredEvent(
          establishment._id.toString(),
          establishment.name,
          this.extractOwnerId(establishment.ownerId),
          expiredAt,
          inForce.cancelOpenOrders,
        ),
      );
      this.logger.log(
        `Emitted subscription.expired event for establishment ${establishment._id.toString()}`,
      );
    }
  }

  /**
   * The flip and the stop record in one compare-and-set: the stop in force
   * after it when this call won it, else null. The cached shop read is
   * dropped so the suspension shows at once. The owner is told what that
   * stop does with the open orders (an admin's "keep" stays in force).
   *
   * An admin stop in force (status SUSPENDED, INACTIVE or REJECTED with its
   * STORE_SUSPENDED stop) keeps its stop: the scan never overrides an
   * admin's choice, such as keeping the open orders. The subscription still
   * flips. A STORE_SUSPENDED stop left on a store trading again (reactivated
   * on schedule) is replaced.
   */
  private async stopStore(
    id: Types.ObjectId,
    stillLapsed: Record<string, unknown>,
    stop: { code: OrderCancellationCode; at: Date; cancelOpenOrders: boolean },
  ): Promise<Pick<TradingStop, 'cancelOpenOrders'> | null> {
    const adminStopInForce = {
      $and: [
        { $in: ['$status', [...ADMIN_STOP_STATUSES]] },
        { $eq: ['$tradingStop.code', 'STORE_SUSPENDED'] },
      ],
    };
    const flipped = await this.establishmentModel
      .findOneAndUpdate(
        { _id: id, ...stillLapsed },
        [
          {
            $set: {
              subscriptionStatus: 'suspended',
              isActive: false,
              tradingStop: { $cond: [adminStopInForce, '$tradingStop', { $literal: stop }] },
            },
          },
        ],
        { new: true, projection: { tradingStop: 1, googlePlaceId: 1, publicSlug: 1 } },
      )
      .lean<{ tradingStop?: TradingStop; googlePlaceId?: string; publicSlug?: string }>()
      .exec();
    if (!flipped) {
      return null;
    }
    // The suspension shows at once on every cached read and on the website.
    await forgetStoreReads(
      { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
      {
        id: id.toString(),
        googlePlaceId: flipped.googlePlaceId,
        publicSlug: flipped.publicSlug,
      },
    );
    // Never absent after the flip: the pipeline writes one or keeps the admin's.
    return { cancelOpenOrders: flipped.tradingStop?.cancelOpenOrders ?? true };
  }

  private extractOwnerId(owner: unknown): string {
    if (owner && typeof owner === 'object') {
      const o = owner as { _id?: { toString(): string }; toString?: () => string };
      if (o._id && typeof o._id.toString === 'function') {
        return o._id.toString();
      }
      if (typeof o.toString === 'function') {
        return o.toString();
      }
    }
    return '';
  }
}
