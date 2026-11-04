import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';

import { appError } from '../../common/errors';
import { CacheService } from '../../common/services/cache.service';
import { Offer, OfferDocument } from '../../offers/schemas/offer.schema';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import {
  releaseReservation,
  type SoldOutTransition,
} from '../../orders/utils/offer-inventory.util';
import { idOf } from '../../orders/utils/order-completed-event.util';
import { invalidateOrderStatsCaches } from '../../orders/utils/order-stats-cache.util';
import { KonnectService } from '../../subscription/services/konnect.service';
import { PaymentAttempt } from '../schemas/payment-attempt.schema';

import { KonnectOrderService } from './konnect-order.service';

/** Why an unpaid order was closed. Recorded on the order; never shown as is. */
export type UnpaidCloseReason =
  'payment_window_ended' | 'payment_failed' | 'payment_amount_mismatch';

const CLOSE_REASON_TEXT: Record<UnpaidCloseReason, string> = {
  payment_window_ended: 'Payment not completed in time',
  payment_failed: 'Payment did not go through',
  payment_amount_mismatch: 'Payment amount did not match the order',
};

/**
 * What became of an order whose payment Konnect reports completed:
 * - settled: confirmed (or already changed by someone else);
 * - closed: the payment was set aside for a refund (wrong amount), so the
 *   order can never be confirmed with it and was closed;
 * - unresolved: still waiting (a webhook holds the attempt, or no attempt
 *   matches the reference) - the caller keeps asking.
 */
export type CompletedPaymentOutcome = 'settled' | 'closed' | 'unresolved';

/** What the customer's phone reported when it came back from Konnect. */
export type PaymentReturnOutcome = 'failed';

/**
 * An online order waiting for its payment (PENDING_PAYMENT, stock held).
 *
 * Konnect's payment status is only `completed` or `pending`: a declined card
 * leaves it `pending` so the customer can try again on the same page
 * (https://docs.konnect.network/docs/en/api-integration/endpoints/get-payment-details).
 * So nothing here ever reads "slow" or "unreachable" as "failed". This service
 * closes an unpaid order only when:
 * - Konnect says the payment is not completed AND the payment window has ended
 *   (PaymentExpiryTask) or the checkout came back on Konnect's fail page
 *   (check with outcome 'failed');
 * - Konnect never opened a payment page for it (no reference: nothing can have
 *   been paid) and the window ended or a failure was reported;
 * - the completed payment was set aside for a refund because its amount was
 *   wrong, so it can never confirm the order.
 * The customer's own cancel and an account closure close unpaid orders through
 * OrdersService, outside this service.
 */
@Injectable()
export class UnpaidOrderService {
  private readonly logger = new Logger(UnpaidOrderService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    private readonly konnectService: KonnectService,
    private readonly konnectOrderService: KonnectOrderService,
    private readonly cacheService: CacheService,
  ) {}

  /**
   * The customer's phone asks right after Konnect sent it back (and keeps
   * asking while the answer is pending): settle what Konnect says now instead
   * of waiting for the webhook or the 5-minute reconciliation.
   *
   * - completed: confirmed through the webhook path (same claim, same
   *   records, idempotent with the webhook and reconciliation);
   * - not completed, outcome 'failed': closed now, stock back on sale;
   * - not completed, no outcome: left as is;
   * - Konnect unreachable or erroring: left as is - the phone keeps checking,
   *   and expiry asks again before closing anything.
   *
   * Only the order's customer may ask: 404 / 403 as every other order route
   * (OrdersService.findById). Past those checks it never throws: a write that
   * fails is logged and the order is left as the database has it, and the
   * caller re-reads the order (the phone keeps checking, expiry asks again).
   */
  async checkOrderPayment(
    orderId: string,
    customerId: string,
    outcome?: PaymentReturnOutcome,
  ): Promise<void> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .select('customerId status paymentStatus paymentSession.reference')
      .lean();
    if (order === null) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
    if (order.customerId.toString() !== customerId) {
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }
    if (
      order.status !== OrderStatus.PENDING_PAYMENT ||
      order.paymentStatus === PaymentStatus.PAID
    ) {
      return;
    }
    const reference = order.paymentSession?.reference;
    if (!reference) {
      // Konnect never opened a page for it: there is nothing that could be
      // paid. A reported failure closes it; otherwise expiry will.
      if (outcome === 'failed') {
        await this.settleQuietly(orderId, async () => {
          await this.close(order._id, 'payment_failed');
        });
      }
      return;
    }

    let completed: boolean;
    try {
      const details = await this.konnectService.getPaymentDetails(reference);
      completed = details.payment.status === 'completed';
    } catch (error) {
      this.logger.warn(
        `Payment check for order ${orderId}: Konnect unreachable, left pending (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
      return;
    }

    if (completed) {
      await this.settleQuietly(orderId, async () => {
        await this.settleCompleted(order._id, reference);
      });
      return;
    }
    if (outcome === 'failed') {
      await this.settleQuietly(orderId, async () => {
        await this.close(order._id, 'payment_failed');
      });
    }
  }

  /**
   * Konnect reports the payment completed: confirm through the webhook path
   * (same claim, same records, idempotent with the webhook and
   * reconciliation). If that left the order waiting because the payment was
   * set aside for a refund (wrong amount, attempt `anomalous`, refund case
   * opened), close it: that payment can never confirm it, and holding the
   * food for it would last forever.
   */
  async settleCompleted(
    orderId: Types.ObjectId,
    reference: string,
  ): Promise<CompletedPaymentOutcome> {
    await this.konnectOrderService.handleOrderWebhook(reference);

    const after = await this.orderModel.findById(orderId).select('status paymentStatus').lean();
    if (
      after?.status !== OrderStatus.PENDING_PAYMENT ||
      after.paymentStatus === PaymentStatus.PAID
    ) {
      return 'settled';
    }
    const attempt = await this.paymentAttemptModel.findOne({ reference }).select('status').lean();
    if (attempt?.status === 'anomalous') {
      const closed = await this.close(orderId, 'payment_amount_mismatch');
      const outcome: CompletedPaymentOutcome = closed ? 'closed' : 'settled';
      return outcome;
    }
    return 'unresolved';
  }

  private async settleQuietly(orderId: string, settle: () => Promise<unknown>): Promise<void> {
    try {
      await settle();
    } catch (error) {
      this.logger.warn(
        `Payment check for order ${orderId}: not settled, left as is for the next check (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  }

  /**
   * Claim first, then release, in one transaction. Between the caller's read
   * (and its question to Konnect) and this claim, the webhook may have
   * confirmed the order, the customer cancelled it, or another run closed it;
   * the claim re-checks PENDING_PAYMENT, so any of those wins and nothing here
   * is written - not the status, not the stock, not the attempts. A payment
   * that still completes later is refunded by the late-payment path
   * (KonnectOrderService.reconcileUnfulfilledPayment), never resurrected.
   *
   * Returns true when this call closed the order.
   */
  async close(orderId: Types.ObjectId, reason: UnpaidCloseReason): Promise<boolean> {
    const session = await this.connection.startSession();
    let closed = false;
    let transitions: SoldOutTransition[] = [];
    let countedFor: Array<string | undefined> = [];
    try {
      await session.withTransaction(async () => {
        closed = false;
        transitions = [];
        countedFor = [];
        const claimed = await this.orderModel.findOneAndUpdate(
          {
            _id: orderId,
            status: OrderStatus.PENDING_PAYMENT,
            paymentStatus: { $ne: PaymentStatus.PAID },
          },
          {
            status: OrderStatus.EXPIRED,
            paymentStatus: PaymentStatus.FAILED,
            expiredAt: new Date(),
            cancellationReason: CLOSE_REASON_TEXT[reason],
          },
          {
            session,
            projection: { items: 1, merchantId: 1, customerId: 1, establishmentId: 1 },
          },
        );
        if (!claimed) {
          return;
        }
        closed = true;
        countedFor = [
          idOf(claimed.merchantId),
          idOf(claimed.customerId),
          idOf(claimed.establishmentId),
        ];

        await this.paymentAttemptModel.updateMany(
          { orderId, active: true },
          { status: 'expired', active: false, failedReason: CLOSE_REASON_TEXT[reason] },
          { session },
        );

        // The claimed document's items, not the caller's: the same read that
        // won the claim. Reopens a SOLD_OUT offer that has stock again.
        transitions = await releaseReservation(
          this.offerModel,
          (claimed.items ?? []).map(item => ({
            offerId: item.offerId as Types.ObjectId,
            quantity: item.quantity ?? 1,
          })),
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    if (closed) {
      // After the commit: the figures of the merchant, the customer and the
      // point's managers (`invalidateOrderStatsCaches`; a cache outage is logged there).
      await invalidateOrderStatsCaches(this.cacheService, ...countedFor);
      this.logger.log(`Unpaid order ${orderId.toString()} closed (${reason}), stock released`);
      for (const { offerId, to, available } of transitions) {
        this.logger.log(`Offer ${offerId.toString()} is now ${to} (${available} available)`);
      }
    } else {
      this.logger.log(`Unpaid order ${orderId.toString()} changed since it was read, left as is`);
    }
    return closed;
  }
}
