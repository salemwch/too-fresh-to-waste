import { UserRole } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../app-config/feature-flags';
import {
  Establishment,
  type EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import {
  assertCanPublish,
  assertPublishingNotStopped,
  type PublishGateInput,
} from '../offers/utils/publish-gate.util';
import type { StoredBagListing } from './bag-listings.service';
import { DailyBagAlertsService } from './daily-bag-alerts.service';
import { DailyBagsService } from './daily-bags.service';
import { BagListing, type BagListingDocument } from './schemas/bag-listing.schema';
import {
  DailyAvailability,
  type DailyAvailabilityDocument,
} from './schemas/daily-availability.schema';
import { DAILY_BAG_MAX_ATTEMPTS, sweepStepAt, type SweepStep } from './utils/daily-bag-sweep.util';
import { dayPlan, shopMoment, type DayRecord, type ShopMoment } from './utils/day-plan.util';

/** A day's record as the sweep reads it. */
interface SweptDay extends DayRecord {
  listingId: Types.ObjectId;
  prompt?: { sentAt?: Date | null; attempts?: number } | null;
  notice?: { sentAt?: Date | null; attempts?: number } | null;
}

/** The shop fields the sweep reads: who acts as the owner, and whether it may sell. */
interface SweptShop extends PublishGateInput {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
}

const SHOP_FIELDS =
  'ownerId status subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop ordersPause publishingStop';

/** What one run did, for the log. */
export interface SweepSummary {
  prompts: number;
  notices: number;
  published: number;
}

const SUMMARY_FIELD: Readonly<Record<SweepStep, keyof SweepSummary>> = {
  prompt: 'prompts',
  notice: 'notices',
  publish: 'published',
};

/**
 * The days a bag may still go on sale by the sweep: nothing decided, or only
 * today's number (`dayPlan`). Paused, failed, on sale, cancelled, ended,
 * switched off, to set up or not scheduled: nothing to alert or publish.
 */
const OPEN_STATES: ReadonlySet<string> = new Set(['planned', 'adjusted']);

/**
 * The Surprise Bag sweep (`.claude/work/merchant-daily-availability.md`, One
 * bag, one day and Alerts), every minute (`DailyBagsSweepTask`), while
 * `FEATURE_DAILY_AVAILABILITY` is on. For each active bag the week has on
 * today (Tunis), or that the shop gave a quantity for today, by the clock
 * (`sweepStepAt`, the bag's one sale time) and the day's own state (`dayPlan`,
 * planned or adjusted only):
 *
 * - a bag that asks every day gets its alert from `saleTime - 20` until the
 *   sale time; with no answer, nothing goes on sale;
 * - an automatic bag gets its notice from `saleTime - 15` until the sale
 *   time, then goes on sale from the sale time until the pickup ends, with
 *   the day's number, through the shop's own publication, as its owner
 *   (`DailyBagsService.publishOnSchedule`).
 *
 * An alert goes only to a shop that may publish now (approved, trading, not
 * paused, not stopped for the day): telling a shop to publish what would be
 * refused helps nobody. The automatic publication is not held back that
 * way: its refusal is recorded on the day, with its reason, for the shop to
 * read. Each bag is handled on its own, so one failing does not stop the rest.
 */
@Injectable()
export class DailyBagsSweepService {
  private readonly logger = new Logger(DailyBagsSweepService.name);

  constructor(
    @InjectModel(BagListing.name)
    private readonly bagListingModel: Model<BagListingDocument>,
    @InjectModel(DailyAvailability.name)
    private readonly dayModel: Model<DailyAvailabilityDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly dailyBags: DailyBagsService,
    private readonly alerts: DailyBagAlertsService,
    private readonly configService: ConfigService,
  ) {}

  /** One run, at the time it is called. Reads and writes nothing while the feature is off. */
  async run(): Promise<SweepSummary> {
    const summary: SweepSummary = { prompts: 0, notices: 0, published: 0 };
    if (!isFeatureEnabled(this.configService, FeatureFlag.DAILY_AVAILABILITY)) {
      return summary;
    }
    const now = shopMoment(new Date());
    // Today's quantity beats the week: a day the week leaves off that the
    // shop gave a number is swept too (`adjusted`), at the bag's own sale time.
    const givenToday = await this.dayModel
      .find({ date: now.date, quantity: { $exists: true } })
      .select('listingId')
      .lean<Array<{ listingId: Types.ObjectId }>>()
      .exec();
    const listings = await this.bagListingModel
      .find({
        status: 'active',
        $or: [
          { [`weekly.${now.weekday}.enabled`]: true },
          { _id: { $in: givenToday.map(day => day.listingId) } },
        ],
      })
      .lean<StoredBagListing[]>()
      .exec();
    const due = listings.flatMap(listing => {
      const step = sweepStepAt(listing, now.minute);
      return step ? [{ listing, step }] : [];
    });
    if (due.length === 0) {
      return summary;
    }
    const [days, shops] = await Promise.all([
      this.dayModel
        .find({ listingId: { $in: due.map(({ listing }) => listing._id) }, date: now.date })
        .lean<SweptDay[]>()
        .exec(),
      // A closed shop is never found: the Establishment model's find hook adds
      // `isDeleted: { $ne: true }`, so its bags get no alert and no publication.
      this.establishmentModel
        .find({ _id: { $in: due.map(({ listing }) => listing.establishmentId) } })
        .select(SHOP_FIELDS)
        .lean<SweptShop[]>()
        .exec(),
    ]);
    const dayOf = new Map(days.map(day => [String(day.listingId), day]));
    const shopOf = new Map(shops.map(shop => [String(shop._id), shop]));
    for (const { listing, step } of due) {
      const shop = shopOf.get(String(listing.establishmentId));
      const day = dayOf.get(String(listing._id)) ?? null;
      try {
        const done = shop ? await this.handle(listing, step, shop, day, now) : false;
        if (done) {
          summary[SUMMARY_FIELD[step]] += 1;
        }
      } catch (error) {
        this.logger.error(
          `Daily bag ${step} failed for bag ${String(listing._id)}: ${(error as Error).message}`,
          (error as Error).stack,
        );
      }
    }
    return summary;
  }

  /** One bag's step; true when it sent its alert or put its bags on sale. */
  private async handle(
    listing: StoredBagListing,
    step: SweepStep,
    shop: SweptShop,
    day: SweptDay | null,
    now: ShopMoment,
  ): Promise<boolean> {
    const plan = dayPlan(listing, day, now);
    if (!OPEN_STATES.has(plan.state) || plan.quantity === null) {
      return false;
    }
    if (step === 'publish') {
      const published = await this.dailyBags.publishOnSchedule(listing, now, {
        userId: shop.ownerId.toHexString(),
        role: UserRole.MERCHANT,
      });
      return published;
    }
    if (alertDone(day?.[step]) || !maySell(shop)) {
      return false;
    }
    await this.dailyBags.ensureDay(listing, now.date);
    const sent = await this.alerts.send({
      kind: step,
      listingId: listing._id,
      establishmentId: listing.establishmentId,
      ownerId: shop.ownerId,
      date: now.date,
      name: listing.name ?? '',
      quantity: plan.quantity,
      saleTime: listing.saleTime ?? '',
    });
    return sent;
  }
}

/** Claimed already, or no try left: skips a write the claim would refuse anyway. */
function alertDone(alert: { sentAt?: Date | null; attempts?: number } | null | undefined): boolean {
  return Boolean(alert?.sentAt) || (alert?.attempts ?? 0) >= DAILY_BAG_MAX_ATTEMPTS;
}

/** Whether the shop may put an offer on sale now: what its Publish would be told. */
function maySell(shop: SweptShop): boolean {
  try {
    assertCanPublish(shop);
    assertPublishingNotStopped(shop);
    return true;
  } catch {
    return false;
  }
}
