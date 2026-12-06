import { Injectable, Logger, BadRequestException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel, InjectConnection } from '@nestjs/mongoose';
import { Model, Types, Connection, ClientSession } from 'mongoose';

import { MOBILE_APP_SCHEME, OrderStatus, PaymentStatus } from '@foodwaste/shared';

import { PRODUCT_NAME } from '../../common/constants/product.constant';
import { ORDER_PREPARABLE_EVENT, OrderPreparableEvent } from '../../common/events/order.events';
import { perfLog, perfStart } from '../../common/utils/perf-log.util';
import { Establishment } from '../../establishments/schemas/establishment.schema';
import { KonnectService, toMillimes } from '../../subscription/services/konnect.service';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { MerchantWallet } from '../schemas/merchant-wallet.schema';
import { PaymentAttempt } from '../schemas/payment-attempt.schema';
import { PlatformTransaction } from '../schemas/platform-transaction.schema';
import { WalletTransaction } from '../schemas/wallet-transaction.schema';
import { KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES } from '../constants/payment-timeout.constant';
import { RefundRequest } from '../schemas/refund-request.schema';

import { appError } from '../../common/errors';
import { FeatureFlag, isFeatureEnabled } from '../../app-config/feature-flags';
/**
 * Revenue splitting lives in orders/utils/order-pricing.util.ts.
 *
 * The rates that used to sit here (0.81 / 0.19 / 0.05) were applied to
 * `order.pricing.total`. Now that `total` includes the delivery fee, that would
 * pay the merchant 81% of a fee they have no part in earning — leaving the
 * platform to fund a 3 TND driver out of a 0.76 TND share. Every split below
 * therefore uses `pricing.subtotal`, the food line.
 */

/** The order left PENDING_PAYMENT between the webhook's read and its claim. */
class OrderClosedBeforePayment extends Error {}

/** What a payment credited to a merchant's pending balance, as the SALE row recorded it. */
interface SaleCredit {
  amount: number;
  establishmentId: Types.ObjectId;
  merchantId: Types.ObjectId;
}

/** Attempt states nobody is settling: any webhook may reconcile them. */
const RECONCILABLE_BY_ANYONE: readonly string[] = ['pending', 'expired', 'failed'];
/** The webhook that claimed an attempt ('processing') may also reconcile it. */
const RECONCILABLE_BY_OWNER: readonly string[] = ['processing', 'expired', 'failed'];

@Injectable()
export class KonnectOrderService implements OnModuleInit {
  private readonly logger = new Logger(KonnectOrderService.name);
  private readonly paymentTimeoutMinutes: number;
  private readonly orderWebhookUrl: string;
  private readonly mobileDeepLink: string;

  constructor(
    private readonly konnectService: KonnectService,
    private readonly configService: ConfigService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    @InjectModel(MerchantWallet.name)
    private readonly walletModel: Model<MerchantWallet>,
    @InjectModel(WalletTransaction.name)
    private readonly walletTxModel: Model<WalletTransaction>,
    @InjectModel(PlatformTransaction.name)
    private readonly platformTxModel: Model<PlatformTransaction>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<Establishment>,
    @InjectModel(RefundRequest.name)
    private readonly refundRequestModel: Model<RefundRequest>,
    private readonly eventEmitter: EventEmitter2,
  ) {
    this.paymentTimeoutMinutes = this.configService.get<number>(
      'KONNECT_PAYMENT_TIMEOUT_MINUTES',
      KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES,
    );
    this.orderWebhookUrl = this.configService.get<string>(
      'KONNECT_ORDER_WEBHOOK_URL',
      'http://localhost:3000/api/v1/payments/webhook/konnect',
    );
    this.mobileDeepLink = this.configService.get<string>('MOBILE_DEEP_LINK', MOBILE_APP_SCHEME);
  }

  async onModuleInit(): Promise<void> {
    await this.paymentAttemptModel.ensureIndexes();
    await this.walletModel.ensureIndexes();
    await this.walletTxModel.ensureIndexes();
    await this.platformTxModel.ensureIndexes();
    await this.refundRequestModel.ensureIndexes();
  }

  /**
   * Starting a payment obeys FEATURE_ONLINE_PAYMENT. Finishing one does not:
   * webhooks, reconciliation and expiry still settle what is already in flight.
   */
  private assertOnlinePaymentEnabled(): void {
    if (!isFeatureEnabled(this.configService, FeatureFlag.ONLINE_PAYMENT)) {
      throw new BadRequestException(appError('ONLINE_PAYMENT_UNAVAILABLE'));
    }
  }

  async initOrderPayment(
    order: OrderDocument,
    user: { firstName: string; lastName: string; email: string },
  ): Promise<{ payUrl: string; paymentRef: string }> {
    this.assertOnlinePaymentEnabled();
    const t0 = performance.now();
    const orderId = (order._id as Types.ObjectId).toString();
    const amountInMillimes = toMillimes(order.pricing.total);

    const [updatedOrder, result] = await Promise.all([
      this.orderModel.findByIdAndUpdate(
        order._id,
        { $inc: { paymentAttemptSequence: 1 } },
        { new: true },
      ),
      this.konnectService.initPayment(
        {
          amount: amountInMillimes,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          orderId: order.orderNumber,
          description: `${PRODUCT_NAME} - ${order.orderNumber}`,
        },
        {
          successUrl: `${this.mobileDeepLink}://order-payment-success?orderId=${orderId}`,
          failUrl: `${this.mobileDeepLink}://order-payment-failed?orderId=${orderId}`,
          webhook: this.orderWebhookUrl,
          lifespan: this.paymentTimeoutMinutes,
          addPaymentFeesToAmount: false,
        },
      ),
    ]);
    const tKonnect = perfStart();
    perfLog(m => this.logger.log(m), 'DB increment + Konnect API (parallel)', t0);

    const attemptNumber = updatedOrder?.paymentAttemptSequence ?? 1;
    const providerExpiresAt = new Date(Date.now() + this.paymentTimeoutMinutes * 60 * 1000);

    await Promise.all([
      this.paymentAttemptModel.create({
        orderId: order._id,
        attemptNumber,
        provider: 'konnect',
        reference: result.paymentRef,
        amount: order.pricing.total,
        currency: 'TND',
        status: 'pending',
        active: true,
        providerExpiresAt,
      }),
      this.orderModel.findByIdAndUpdate(
        order._id,
        {
          paymentSession: {
            provider: 'konnect',
            reference: result.paymentRef,
            payUrl: result.payUrl,
            expiresAt: providerExpiresAt,
          },
        },
        { writeConcern: { w: 1, j: false } },
      ),
    ]);
    perfLog(m => this.logger.log(m), 'Post-Konnect DB writes (parallel)', tKonnect);
    perfLog(m => this.logger.log(m), 'initOrderPayment total', t0);

    return { payUrl: result.payUrl, paymentRef: result.paymentRef };
  }

  async handleOrderWebhook(paymentRef: string): Promise<void> {
    const attempt = await this.paymentAttemptModel.findOne({
      reference: paymentRef,
    });
    if (!attempt) {
      this.logger.warn(`Webhook: no PaymentAttempt found for ref ${paymentRef}`);
      return;
    }

    if (['paid', 'processing', 'anomalous'].includes(attempt.status)) {
      this.logger.log(`Webhook: ref ${paymentRef} already ${attempt.status}, skipping`);
      return;
    }

    let details;
    try {
      details = await this.konnectService.getPaymentDetails(paymentRef);
    } catch (error) {
      this.logger.warn(
        `Webhook: could not verify ref ${paymentRef} with Konnect: ${(error as Error).message}`,
      );
      return;
    }

    if (details.payment.status !== 'completed') {
      return;
    }

    const expectedMillimes = toMillimes(attempt.amount);
    if (details.payment.amount !== expectedMillimes) {
      this.logger.error(
        `Webhook: amount mismatch for ref ${paymentRef}. Expected ${expectedMillimes} millimes, got ${details.payment.amount}`,
      );
      // The customer's money was captured by Konnect for the wrong amount. Do
      // NOT credit the merchant, but flag it as an anomaly and open a refund
      // request so it is reconciled — otherwise the attempt stays pending and
      // both this webhook and the expiry task reprocess it forever.
      const failedReason = `Amount mismatch: expected ${expectedMillimes} millimes, got ${details.payment.amount}`;
      const mismatchOrder = await this.orderModel.findById(attempt.orderId);
      if (!mismatchOrder) {
        // No order to attach a refund case to: flag it for manual handling.
        await this.paymentAttemptModel.findOneAndUpdate(
          { _id: attempt._id, status: { $in: RECONCILABLE_BY_ANYONE } },
          {
            status: 'anomalous',
            active: false,
            konnectPaymentId: details.payment.id,
            failedReason,
          },
        );
        return;
      }
      await this.reconcileUnfulfilledPayment({
        attempt,
        order: mismatchOrder,
        paymentRef,
        konnectPaymentId: details.payment.id,
        from: RECONCILABLE_BY_ANYONE,
        failedReason,
        notes: `Amount mismatch: charged ${details.payment.amount} millimes, expected ${expectedMillimes}`,
      });
      return;
    }

    const order = await this.orderModel.findById(attempt.orderId);
    if (!order) {
      this.logger.error(`Webhook: order not found for ref ${paymentRef}`);
      return;
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      // Paid by another attempt: this capture is a second payment. A repeat of
      // the webhook that paid it finds its own attempt 'paid', which the claim
      // inside the reconciliation does not match, so it changes nothing.
      await this.reconcileUnfulfilledPayment({
        attempt,
        order,
        paymentRef,
        konnectPaymentId: details.payment.id,
        from: RECONCILABLE_BY_ANYONE,
        failedReason: 'Late capture: order already paid by another attempt',
        notes: `Late capture: attempt #${attempt.attemptNumber} completed after order was already paid`,
      });
      return;
    }

    if ([OrderStatus.CANCELLED, OrderStatus.EXPIRED].includes(order.status as OrderStatus)) {
      await this.reconcileClosedOrderPayment(
        order,
        attempt,
        paymentRef,
        details.payment.id,
        RECONCILABLE_BY_ANYONE,
      );
      return;
    }

    const claimed = await this.paymentAttemptModel.findOneAndUpdate(
      { _id: attempt._id, status: 'pending' },
      { status: 'processing', claimedAt: new Date() },
      { new: true },
    );

    if (!claimed) {
      /*
       * The attempt is no longer pending. If another webhook holds it
       * ('processing') or settled it ('paid', 'anomalous'), this delivery is a
       * duplicate. If it was closed - by the expiry task, or superseded by a
       * retry - the money was still captured, and an attempt that is not the
       * order's live one must never fulfil it: refund, never drop.
       */
      const latest = await this.paymentAttemptModel.findById(attempt._id).select('status').lean();
      if (latest?.status === 'expired' || latest?.status === 'failed') {
        const current = (await this.orderModel.findById(order._id)) ?? order;
        await this.reconcileUnfulfilledPayment({
          attempt,
          order: current,
          paymentRef,
          konnectPaymentId: details.payment.id,
          from: RECONCILABLE_BY_ANYONE,
          failedReason: `Captured after the attempt was ${latest.status}`,
          notes: `Payment completed on attempt #${attempt.attemptNumber} after it was ${latest.status} (order ${current.status}); order not fulfilled from it`,
        });
        return;
      }
      this.logger.log(`Webhook: ref ${paymentRef} already claimed, skipping`);
      return;
    }

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        // Still ours: the expiry task closes 'processing' attempts with the
        // order, and then the order claim below fails as well.
        const paid = await this.paymentAttemptModel.findOneAndUpdate(
          { _id: attempt._id, status: 'processing' },
          { status: 'paid', active: false, konnectPaymentId: details.payment.id },
          { session, projection: { _id: 1 } },
        );
        if (!paid) {
          throw new OrderClosedBeforePayment();
        }

        const nextStatus =
          order.deliveryMode === 'delivery' ? OrderStatus.CONFIRMED : OrderStatus.RESERVED;

        // Conditional on the order still awaiting payment. The read above came
        // before this transaction; if the expiry task (or a cancellation) closed
        // the order since, its stock is already released, and confirming it
        // now would sell stock that is no longer reserved.
        const confirmed = await this.orderModel.findOneAndUpdate(
          {
            _id: order._id,
            status: OrderStatus.PENDING_PAYMENT,
            paymentStatus: { $ne: PaymentStatus.PAID },
          },
          {
            paymentStatus: PaymentStatus.PAID,
            status: nextStatus,
            // Starts the consumer's 30-minute cancel window; same write as PAID.
            paidAt: new Date(),
          },
          { session, projection: { _id: 1 } },
        );
        if (!confirmed) {
          throw new OrderClosedBeforePayment();
        }

        await this.createSaleRecords(
          order,
          attempt as PaymentAttempt & { _id: Types.ObjectId },
          session,
        );
      });

      this.logger.log(`Webhook: order ${order._id} confirmed PAID via ref ${paymentRef}`);
    } catch (txError) {
      if (txError instanceof OrderClosedBeforePayment) {
        // The transaction rolled back: no 'paid' attempt, no sale records.
        // The money was still captured, so treat it exactly like a payment
        // that arrived for an order already closed.
        const closed = (await this.orderModel.findById(order._id)) ?? order;
        await this.reconcileClosedOrderPayment(
          closed,
          attempt,
          paymentRef,
          details.payment.id,
          RECONCILABLE_BY_OWNER,
        );
        return;
      }
      // Hand the attempt back for the provider's retry - only if still ours.
      await this.paymentAttemptModel.findOneAndUpdate(
        { _id: attempt._id, status: 'processing' },
        { status: 'pending', claimedAt: null },
      );
      this.logger.error(
        `Webhook: transaction failed for ref ${paymentRef}: ${(txError as Error).message}`,
      );
      throw txError;
    } finally {
      await session.endSession();
    }
    // Reached only once the transaction above committed: every failure path
    // returns or throws. The shop is told now, and only by the webhook whose
    // conditional write took the order off PENDING_PAYMENT.
    this.announcePreparable(order._id.toString());
  }

  /**
   * The paid order can be prepared (`ORDER_PREPARABLE_EVENT`, heard by the
   * shop's new-order alert and, for a delivery order, the nearby drivers' push). Never fails the webhook: the payment is settled
   * whatever a listener does.
   */
  private announcePreparable(orderId: string): void {
    try {
      this.eventEmitter.emit(ORDER_PREPARABLE_EVENT, new OrderPreparableEvent(orderId));
    } catch (error) {
      this.logger.error(
        `Webhook: order ${orderId} paid, but its shop alert was not announced: ${(error as Error).message}`,
      );
    }
  }

  /** A captured payment for an order that was cancelled or expired. */
  private async reconcileClosedOrderPayment(
    order: OrderDocument,
    attempt: { _id: unknown; amount: number },
    paymentRef: string,
    konnectPaymentId: string,
    from: readonly string[],
  ): Promise<void> {
    await this.reconcileUnfulfilledPayment({
      attempt,
      order,
      paymentRef,
      konnectPaymentId,
      from,
      failedReason: `Order already ${order.status} when payment completed`,
      notes: `Payment completed after order was ${order.status}`,
    });
  }

  /**
   * The one way a captured payment that will not fulfil its order is
   * reconciled: the attempt becomes 'anomalous' and a refund case is opened
   * for that payment, together or not at all. The merchant is never credited
   * and the order and its stock are not touched.
   *
   * Exactly once per payment: the attempt claim only matches from `from`, so
   * a duplicate or concurrent webhook finds it already 'anomalous'; and the
   * refund case is keyed by the provider reference (unique), not by order -
   * an order can have more than one captured payment, and each needs its own.
   * If either write fails the transaction rolls back and this throws, so the
   * webhook errors and the provider's retry reprocesses it.
   */
  private async reconcileUnfulfilledPayment(input: {
    attempt: { _id: unknown; amount: number };
    order: Pick<OrderDocument, '_id' | 'customerId'>;
    paymentRef: string;
    konnectPaymentId: string;
    from: readonly string[];
    failedReason: string;
    notes: string;
  }): Promise<void> {
    const session = await this.connection.startSession();
    let reconciled = false;
    try {
      await session.withTransaction(async () => {
        const claimed = await this.paymentAttemptModel.findOneAndUpdate(
          { _id: input.attempt._id, status: { $in: input.from } },
          {
            status: 'anomalous',
            active: false,
            konnectPaymentId: input.konnectPaymentId,
            failedReason: input.failedReason,
          },
          { session, projection: { _id: 1 } },
        );
        reconciled = claimed !== null;
        if (!claimed) {
          return;
        }
        await this.refundRequestModel.findOneAndUpdate(
          { providerReference: input.paymentRef },
          {
            $setOnInsert: {
              orderId: input.order._id,
              requestedBy: input.order.customerId,
              reason: 'anomalous_payment',
              amount: input.attempt.amount,
              currency: 'TND',
              providerReference: input.paymentRef,
              status: 'pending',
              notes: input.notes,
            },
          },
          { upsert: true, session },
        );
      });
    } finally {
      await session.endSession();
    }
    if (reconciled) {
      this.logger.warn(
        `Webhook: ref ${input.paymentRef} on order ${String(input.order._id)} will not fulfil it (${input.failedReason}); refund case opened`,
      );
    }
  }

  async createRetrySession(
    order: OrderDocument,
    user: { firstName: string; lastName: string; email: string },
  ): Promise<{ payUrl: string; paymentRef: string }> {
    this.assertOnlinePaymentEnabled();
    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new BadRequestException(appError('ORDER_NOT_AWAITING_PAYMENT'));
    }

    const activeAttempt = await this.paymentAttemptModel
      .findOne({ orderId: order._id, active: true })
      .sort({ attemptNumber: -1 });

    if (activeAttempt) {
      try {
        const details = await this.konnectService.getPaymentDetails(activeAttempt.reference);

        if (details.payment.status === 'completed') {
          await this.handleOrderWebhook(activeAttempt.reference);
          throw new BadRequestException(appError('PAYMENT_ALREADY_SUCCEEDED'));
        }

        // Only resume the existing checkout if it is still open on Konnect's
        // side. A 'failed' (or otherwise non-pending) payment leaves a dead
        // payUrl — supersede it and open a fresh session instead.
        if (
          details.payment.status === 'pending' &&
          activeAttempt.providerExpiresAt &&
          new Date(activeAttempt.providerExpiresAt) > new Date()
        ) {
          if (order.paymentSession?.payUrl) {
            return {
              payUrl: order.paymentSession.payUrl,
              paymentRef: activeAttempt.reference,
            };
          }
        }
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw error;
        }
        this.logger.warn(
          `Retry: could not verify previous attempt ${activeAttempt.reference}: ${(error as Error).message}`,
        );
      }

      // Only a pending attempt can be superseded. One a webhook is already
      // settling ('processing' or 'paid') means the customer has paid: opening
      // a second session would invite a second charge.
      const superseded = await this.paymentAttemptModel.findOneAndUpdate(
        { _id: activeAttempt._id, status: 'pending' },
        { status: 'expired', active: false, failedReason: 'Superseded by retry' },
      );
      if (!superseded) {
        const latest = await this.paymentAttemptModel
          .findById(activeAttempt._id)
          .select('status')
          .lean();
        if (latest?.status === 'processing' || latest?.status === 'paid') {
          throw new BadRequestException(appError('PAYMENT_ALREADY_SUCCEEDED'));
        }
      }
    }

    return this.initOrderPayment(order, user);
  }

  /**
   * Pickup confirmed: pending -> available for an online PICKUP sale.
   *
   * Moves out of pending exactly what the payment put in (the SALE row's
   * amount) - 100% for sales made under the commission-settlement model, 81%
   * for sales paid before it - so a rule change between payment and pickup
   * can never overdraw pending. Puts `merchantAmount` into available: the
   * full subtotal on a NORMAL sale, `subtotal - settled` on a SETTLEMENT,
   * as decided by CommissionService in the same transaction.
   *
   * A delivery has no SALE row - the driver paid the merchant in cash at
   * pickup - so there is nothing to move.
   */
  async processPickupConfirmation(
    order: OrderDocument,
    merchantAmount: number,
    session?: ClientSession,
  ): Promise<void> {
    if (!Number.isFinite(merchantAmount) || merchantAmount < 0) {
      throw new Error(
        `Invalid merchantAmount ${String(merchantAmount)} for order ${order._id.toString()}`,
      );
    }

    const sale = await this.saleFor(order._id, session);
    if (sale === null) {
      return;
    }

    // The wallet the sale credited, not order.establishmentId: callers pass the
    // order plain or populated, and a populated object matches no wallet.
    await this.walletModel.findOneAndUpdate(
      { establishmentId: sale.establishmentId },
      {
        $inc: {
          pendingBalance: -sale.amount,
          availableBalance: parseFloat(merchantAmount.toFixed(3)),
        },
      },
      { ...(session && { session }) },
    );
  }

  /**
   * Reverses the NET_COMMISSION / DONATION pair a payment booked before revenue
   * moved to completion. Reads what is there instead of recomputing it: an
   * order paid after the change has no such rows, and reversing a recomputed
   * 19% would book negative revenue for a sale that never earned any.
   *
   * `ordered: true` is mandatory: Mongoose refuses `create()` with a session
   * and several documents without it, and the throw aborts the refund.
   */
  private async reverseLegacyPaymentBookings(
    order: OrderDocument,
    session: ClientSession,
  ): Promise<void> {
    const booked = await this.platformTxModel
      .find({
        orderId: order._id,
        type: { $in: ['NET_COMMISSION', 'DONATION'] },
        amount: { $gt: 0 },
      })
      .session(session)
      .lean();
    if (booked.length === 0) {
      return;
    }
    await this.platformTxModel.create(
      booked.map(row => ({
        orderId: order._id,
        type: row.type,
        amount: -row.amount,
        currency: row.currency,
        reference: `REFUND-${row.reference}`,
      })),
      { session, ordered: true },
    );
  }

  /** What the payment credited to pending for this order, or `null` if nothing. */
  private async saleFor(
    orderId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<SaleCredit | null> {
    const sale = await this.walletTxModel
      .findOne({ orderId, type: 'SALE' })
      .select('amount establishmentId merchantId')
      .session(session ?? null)
      .lean<SaleCredit>();
    return sale ?? null;
  }

  async processRefundRequest(
    order: OrderDocument,
    requestedBy: Types.ObjectId,
    reason: 'consumer_cancel' | 'merchant_cancel',
    session: ClientSession,
  ): Promise<void> {
    /*
     * Reverse exactly what the sale credited to pending (0 for a delivery,
     * which never credited the wallet), not a recomputed share - the SALE row
     * may predate the commission-settlement model.
     */
    const sale = await this.saleFor(order._id, session);

    /*
     * The reversal mirrors the SALE row: its amount, its wallet, its merchant.
     * Not the order's references - OrdersService.cancel passes the order from
     * its populated findById, where they are objects (the wallet filter matched
     * nothing and the REFUND row stored whole objects; found by
     * cancel-window.integration.spec.ts), and a deleted establishment leaves
     * the field missing. No SALE row (a delivery) means nothing was credited,
     * so nothing to reverse.
     */
    if (sale !== null && sale.amount > 0) {
      const merchantAmount = sale.amount;
      await this.walletModel.findOneAndUpdate(
        { establishmentId: sale.establishmentId },
        { $inc: { pendingBalance: -merchantAmount } },
        { session },
      );

      await this.walletTxModel.create(
        [
          {
            establishmentId: sale.establishmentId,
            merchantId: sale.merchantId,
            orderId: order._id,
            type: 'REFUND',
            status: 'CREATED',
            amount: -merchantAmount,
            currency: 'TND',
            reference: `REFUND-${order.orderNumber}`,
            notes: `${reason}: reversal of SALE-${order.orderNumber}`,
          },
        ],
        { session },
      );
    }

    await this.reverseLegacyPaymentBookings(order, session);

    // The payment being refunded is the attempt that paid the order. Refund
    // cases are unique per provider reference, so a second refund of the same
    // payment fails here instead of being opened twice.
    const paidAttempt = await this.paymentAttemptModel
      .findOne({ orderId: order._id, status: 'paid' })
      .select('reference')
      .session(session)
      .lean();
    const providerReference = paidAttempt?.reference ?? order.paymentSession?.reference;

    await this.refundRequestModel.create(
      [
        {
          orderId: order._id,
          requestedBy,
          reason,
          amount: order.pricing.total,
          currency: 'TND',
          ...(providerReference ? { providerReference } : {}),
          status: 'pending',
        },
      ],
      { session },
    );
  }

  private async createSaleRecords(
    order: OrderDocument,
    attempt: PaymentAttempt & { _id: Types.ObjectId },
    session: ClientSession,
  ): Promise<void> {
    const establishment = await this.establishmentModel
      .findById(order.establishmentId)
      .select('ownerId')
      .lean();

    if (!establishment) {
      this.logger.error(`createSaleRecords: establishment ${order.establishmentId} not found`);
      return;
    }

    /*
     * Payment time moves the merchant wallet only. TFTW's revenue and the
     * charity pledge are booked when the sale completes - CommissionService
     * (COMMISSION_EARNED / COMMISSION_SETTLED) and DonationsService (DONATION) -
     * for every payment method. Booking them here counted online sales only,
     * at a flat 19%, before anything was earned, and a cancelled order had to
     * be unwound out of revenue it never produced.
     */
    /*
     * Merchant wallet, per the model:
     * - pickup: the FULL subtotal goes to pending. The 19% is not deducted per
     *   sale; it accrues to commissionDue at pickup, and a settlement (if any)
     *   is taken when pending moves to available.
     * - delivery: nothing. The driver pays the merchant in cash from the TFTW
     *   float at pickup - crediting the wallet as well would pay them twice.
     */
    if (order.deliveryMode !== 'delivery') {
      const saleAmount = parseFloat(order.pricing.subtotal.toFixed(3));

      await this.walletTxModel.create(
        [
          {
            establishmentId: order.establishmentId,
            merchantId: establishment.ownerId,
            orderId: order._id,
            paymentAttemptId: attempt._id,
            type: 'SALE',
            status: 'COMPLETED',
            amount: saleAmount,
            currency: 'TND',
            orderTotal: order.pricing.total,
            merchantAmount: saleAmount,
            // Nothing is deducted from this sale; see above.
            platformFee: 0,
            reference: `SALE-${order.orderNumber}`,
          },
        ],
        { session },
      );

      await this.walletModel.findOneAndUpdate(
        { establishmentId: order.establishmentId },
        {
          $inc: { pendingBalance: saleAmount },
          $setOnInsert: {
            merchantId: establishment.ownerId,
            availableBalance: 0,
            currency: 'TND',
          },
        },
        { upsert: true, session },
      );
    }
  }
}
