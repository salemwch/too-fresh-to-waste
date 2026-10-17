import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import * as Sentry from '@sentry/node';
import { Model } from 'mongoose';

import { PaymentStatus } from '@foodwaste/shared';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { PaymentAttempt } from '../schemas/payment-attempt.schema';
import { KonnectOrderService } from '../services/konnect-order.service';

/** One value feeds the scheduler and the Sentry monitor, so they cannot drift. */
export const RECONCILIATION_SCHEDULE = CronSchedule.PAYMENT_RECONCILIATION;
export const RECONCILIATION_TIMEZONE = 'Africa/Tunis';

/**
 * Sentry cron monitor for this job (audit F-09). Every Sentry plan includes
 * one cron monitor and each further one is paid, so it goes to the job whose
 * silence costs most: reconciliation is the safety net that settles payments
 * whose webhook never arrived. It also runs every five minutes, so a missed
 * check-in doubles as a heartbeat for the scheduler and the process: on the
 * free Render plan, an instance that has spun down runs no cron at all.
 *
 * Two consecutive missed or failed runs open an issue (about ten minutes), so
 * a single slow tick does not page anyone.
 */
export const RECONCILIATION_MONITOR_SLUG = 'payment-reconciliation';
export const RECONCILIATION_MONITOR: Parameters<typeof Sentry.withMonitor>[2] = {
  schedule: { type: 'crontab', value: RECONCILIATION_SCHEDULE },
  timezone: RECONCILIATION_TIMEZONE,
  checkinMargin: 2,
  maxRuntime: 10,
  failureIssueThreshold: 2,
  recoveryThreshold: 1,
};

@Injectable()
export class PaymentReconciliationTask {
  private readonly logger = new Logger(PaymentReconciliationTask.name);

  constructor(
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    private readonly konnectOrderService: KonnectOrderService,
    private readonly cronLock: CronLockService,
  ) {}

  /**
   * Re-queries the provider for payments stuck in limbo. Locked because two
   * replicas reconciling the same attempt can both settle it. Only the process
   * that wins the lock reports to the Sentry monitor, since only it ran.
   */
  @Cron(RECONCILIATION_SCHEDULE, { timeZone: RECONCILIATION_TIMEZONE })
  async reconcilePendingPayments(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.PAYMENT_RECONCILIATION,
      CronLockTtl.STANDARD,
      async () => {
        await Sentry.withMonitor(
          RECONCILIATION_MONITOR_SLUG,
          async () => {
            await this.runReconciliation();
          },
          RECONCILIATION_MONITOR,
        );
      },
    );
  }

  private async runReconciliation(): Promise<void> {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);

    const staleAttempts = await this.paymentAttemptModel
      .find({
        status: { $in: ['pending', 'processing'] },
        createdAt: { $lt: fiveMinutesAgo },
      })
      .limit(50);

    const unresolvedOrders = await this.orderModel
      .find({
        status: 'pending_payment',
        paymentExpiresAt: { $lt: fiveMinutesAgo },
        paymentStatus: { $ne: PaymentStatus.PAID },
        'paymentSession.reference': { $exists: true },
      })
      .limit(50);

    const totalWork = staleAttempts.length + unresolvedOrders.length;
    if (totalWork === 0) {
      return;
    }

    this.logger.log(
      `Reconciliation: ${staleAttempts.length} stale attempts, ${unresolvedOrders.length} unresolved orders`,
    );

    for (const attempt of staleAttempts) {
      try {
        if (attempt.status === 'processing') {
          await this.paymentAttemptModel.findByIdAndUpdate(attempt._id, {
            status: 'pending',
            claimedAt: null,
          });
        }
        await this.konnectOrderService.handleOrderWebhook(attempt.reference);
      } catch (error) {
        this.logger.warn(
          `Reconciliation: failed for ref ${attempt.reference}: ${(error as Error).message}`,
        );
      }
    }

    for (const order of unresolvedOrders) {
      if (!order.paymentSession?.reference) {
        continue;
      }
      try {
        await this.konnectOrderService.handleOrderWebhook(order.paymentSession.reference);
      } catch (error) {
        this.logger.warn(
          `Reconciliation: order ${order._id} still unresolved: ${(error as Error).message}`,
        );
      }
    }
  }
}
