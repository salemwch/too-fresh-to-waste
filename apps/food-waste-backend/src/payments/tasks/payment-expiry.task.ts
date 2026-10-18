import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { Model, Connection } from 'mongoose';

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { Offer } from '../../offers/schemas/offer.schema';
import { KonnectService } from '../../subscription/services/konnect.service';
import { KonnectOrderService } from '../services/konnect-order.service';
import { PaymentAttempt } from '../schemas/payment-attempt.schema';

@Injectable()
export class PaymentExpiryTask {
  private readonly logger = new Logger(PaymentExpiryTask.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    private readonly konnectService: KonnectService,
    private readonly konnectOrderService: KonnectOrderService,
    private readonly cronLock: CronLockService,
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
    const expiredOrders = await this.orderModel
      .find({
        status: OrderStatus.PENDING_PAYMENT,
        paymentExpiresAt: { $lte: now },
        paymentStatus: { $ne: PaymentStatus.PAID },
      })
      .limit(50);

    if (expiredOrders.length === 0) {
      return;
    }

    this.logger.log(`Payment expiry: found ${expiredOrders.length} expired orders`);

    for (const order of expiredOrders) {
      await this.processOrderExpiry(order);
    }
  }

  private async processOrderExpiry(order: OrderDocument): Promise<void> {
    if (!order.paymentSession?.reference) {
      await this.expireOrder(order);
      return;
    }

    try {
      const details = await this.konnectService.getPaymentDetails(order.paymentSession.reference);

      if (details.payment.status === 'completed') {
        this.logger.log(
          `Payment expiry: order ${order._id} actually PAID on Konnect, processing instead`,
        );
        await this.konnectOrderService.handleOrderWebhook(order.paymentSession.reference);
        return;
      }

      await this.expireOrder(order);
    } catch (error) {
      this.logger.warn(
        `Payment expiry: Konnect unreachable for order ${order._id}, skipping (reconciliation will retry): ${(error as Error).message}`,
      );
    }
  }

  /**
   * Claim first, then release, in one transaction. The candidate was selected
   * (and Konnect asked) before this runs; in between, the payment webhook may
   * have confirmed it, a customer cancelled it, or another run expired it. The
   * claim re-checks what made it a candidate, so any of those wins and nothing
   * here is written - not the status, not the stock, not the attempts.
   */
  private async expireOrder(order: OrderDocument): Promise<void> {
    const session = await this.connection.startSession();
    let expired = false;
    try {
      await session.withTransaction(async () => {
        const claimed = await this.orderModel.findOneAndUpdate(
          {
            _id: order._id,
            status: OrderStatus.PENDING_PAYMENT,
            paymentStatus: { $ne: PaymentStatus.PAID },
          },
          { status: OrderStatus.EXPIRED, paymentStatus: PaymentStatus.FAILED },
          { session, projection: { items: 1 } },
        );
        expired = claimed !== null;
        if (!claimed) {
          return;
        }

        await this.paymentAttemptModel.updateMany(
          { orderId: order._id, active: true },
          { status: 'expired', active: false },
          { session },
        );

        // The claimed document's items, not the candidate's: the same read
        // that won the claim.
        for (const item of claimed.items ?? []) {
          await this.offerModel.findByIdAndUpdate(
            item.offerId,
            { $inc: { reservedQuantity: -(item.quantity ?? 1) } },
            { session },
          );
        }
      });

      this.logger.log(
        expired
          ? `Payment expired for order ${order._id}, inventory released`
          : `Payment expiry: order ${order._id} changed since it was selected, left as is`,
      );
    } finally {
      await session.endSession();
    }
  }
}
