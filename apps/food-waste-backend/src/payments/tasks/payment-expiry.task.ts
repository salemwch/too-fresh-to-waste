import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { SentryService } from '../../common/services/sentry.service';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { KonnectService } from '../../subscription/services/konnect.service';
import { UnpaidOrderService } from '../services/unpaid-order.service';

const EXPIRY_BATCH = 50;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class PaymentExpiryTask {
  private readonly logger = new Logger(PaymentExpiryTask.name);

  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    private readonly konnectService: KonnectService,
    private readonly unpaidOrders: UnpaidOrderService,
    private readonly cronLock: CronLockService,
    private readonly sentry: SentryService,
  ) {}

  /**
   * Expires unpaid orders and releases their reserved stock. Locked because
   * concurrent replicas would each issue the release/refund for the same order.
   */
  @Cron(CronSchedule.PAYMENT_EXPIRY, { timeZone: 'Africa/Tunis' })
  async handlePaymentExpiry(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.PAYMENT_EXPIRY, CronLockTtl.QUICK, async () => {
      await this.expireStalePayments();
    });
  }

  private async expireStalePayments(): Promise<void> {
    const now = new Date();
    // Never checked first, then the longest since the last failed check: an
    // order Konnect keeps refusing goes to the back, so it cannot hold the
    // batch and starve the orders behind it.
    const expiredOrders = await this.orderModel
      .find({
        status: OrderStatus.PENDING_PAYMENT,
        paymentExpiresAt: { $lte: now },
        paymentStatus: { $ne: PaymentStatus.PAID },
      })
      .sort({ paymentCheckedAt: 1, paymentExpiresAt: 1 })
      .limit(EXPIRY_BATCH);

    if (expiredOrders.length === 0) {
      return;
    }

    this.logger.log(`Payment expiry: found ${expiredOrders.length} expired orders`);

    for (const order of expiredOrders) {
      try {
        await this.processOrderExpiry(order, now);
      } catch (error) {
        this.logger.error(
          `Payment expiry: order ${order._id.toString()} not processed, retried next run: ${messageOf(error)}`,
        );
      }
    }
  }

  /**
   * Konnect is asked before anything is released: a payment that completed is
   * confirmed instead, and an unreachable Konnect closes nothing (the order
   * stays held and is asked again on the next run). See UnpaidOrderService.
   */
  private async processOrderExpiry(order: OrderDocument, now: Date): Promise<void> {
    const reference = order.paymentSession?.reference;
    if (!reference) {
      // No Konnect page was ever opened: nothing can have been paid.
      await this.unpaidOrders.close(order._id, 'payment_window_ended');
      return;
    }

    let completed: boolean;
    try {
      const details = await this.konnectService.getPaymentDetails(reference);
      completed = details.payment.status === 'completed';
    } catch (error) {
      await this.markUnresolved(order, now, `Konnect unreachable (${messageOf(error)})`);
      return;
    }

    if (completed) {
      this.logger.log(
        `Payment expiry: order ${order._id.toString()} actually PAID on Konnect, processing instead`,
      );
      const outcome = await this.unpaidOrders.settleCompleted(order._id, reference);
      if (outcome === 'unresolved') {
        await this.markUnresolved(order, now, 'paid on Konnect but not confirmed');
      }
      return;
    }

    await this.unpaidOrders.close(order._id, 'payment_window_ended');
  }

  /**
   * Nothing is closed on an answer we do not have. The order goes to the back
   * of the queue, and once its own expiry has passed (the offer is over, the
   * food can no longer be collected) one alert is raised so a person settles
   * it: the first failed check after `expiresAt`.
   */
  private async markUnresolved(order: OrderDocument, now: Date, why: string): Promise<void> {
    const id = order._id.toString();
    this.logger.warn(`Payment expiry: order ${id} left pending, asked again next run: ${why}`);
    await this.orderModel.updateOne(
      { _id: order._id, status: OrderStatus.PENDING_PAYMENT },
      { $set: { paymentCheckedAt: now } },
    );

    const expiresAt = order.expiresAt;
    const previous = order.paymentCheckedAt ?? null;
    const pastExpiry = expiresAt instanceof Date && expiresAt.getTime() <= now.getTime();
    const alreadyAlerted = pastExpiry && previous !== null && previous >= expiresAt;
    if (pastExpiry && !alreadyAlerted) {
      const message = `Unpaid order ${id} is past its expiry and its payment is still unresolved: ${why}`;
      this.logger.error(message);
      this.sentry.captureMessage(
        message,
        'error',
        { unpaidOrder: { id, reference: order.paymentSession?.reference ?? null, why } },
        ['payment-unresolved-past-expiry'],
      );
    }
  }
}
