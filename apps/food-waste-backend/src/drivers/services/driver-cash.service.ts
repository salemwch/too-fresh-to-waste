import { randomUUID } from 'crypto';

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types, isValidObjectId } from 'mongoose';

import { Offer, type OfferDocument } from '../../offers/schemas/offer.schema';
import { isOnlinePaymentOrder } from '../../orders/utils/completed-and-paid.util';
import {
  isLockedAfterAttempt,
  MAX_FAILED_CODE_ATTEMPTS,
  recordFailedCodeAttempt,
} from '../../orders/utils/failed-code-attempt.util';
import { moveReservedToSold, releaseReservation } from '../../orders/utils/offer-inventory.util';
import { CommissionService } from '../../payments/services/commission.service';
import { Payment, PaymentDocument, PaymentStatus } from '../../payments/schemas/payment.schema';
import {
  Order,
  OrderDocument,
  OrderStatus,
  PaymentStatus as OrderPaymentStatus,
} from '../../orders/schemas/order.schema';
import {
  DriverCashHandover,
  DriverCashHandoverDocument,
} from '../schemas/driver-cash-handover.schema';
import {
  DriverDeliveryCash,
  DriverDeliveryCashDocument,
} from '../schemas/driver-delivery-cash.schema';
import {
  DriverFloatMovement,
  DriverFloatMovementDocument,
} from '../schemas/driver-float-movement.schema';
import {
  allocateHandover,
  buildMerchantPickupCash,
  recordCollection,
  recordFailure,
  resolveRecovery,
  type DeliveryCashFigures,
  type DeliveryPaymentMethod,
} from '../utils/driver-cash.util';

import { appError } from '../../common/errors';
export type DeliveryFailureReason =
  | 'CUSTOMER_REFUSED'
  | 'CUSTOMER_UNREACHABLE'
  | 'CUSTOMER_UNAVAILABLE'
  | 'MERCHANT_FAULT'
  | 'DRIVER_FAULT';

export type DeliveryRecovery = 'RECOVERABLE_PENDING' | 'RETURNED_TO_MERCHANT' | 'UNRECOVERABLE';

const FAULT_PARTY: Readonly<Record<DeliveryFailureReason, 'CUSTOMER' | 'MERCHANT' | 'DRIVER'>> =
  Object.freeze({
    CUSTOMER_REFUSED: 'CUSTOMER',
    CUSTOMER_UNREACHABLE: 'CUSTOMER',
    CUSTOMER_UNAVAILABLE: 'CUSTOMER',
    MERCHANT_FAULT: 'MERCHANT',
    DRIVER_FAULT: 'DRIVER',
  });

/** A COLLECTED record older than this is flagged in reconciliation. */
const STALE_COLLECTION_HOURS = 24;

const round3 = (value: number): number => parseFloat(value.toFixed(3));

export interface DriverInstruction {
  payMerchant: number;
  collectFromCustomer: number;
  driverKeeps: number;
  frozenAt: Date;
}

/**
 * Every money movement of a delivery, and the cash reconciliation between TFTW
 * and its drivers. Model: `.claude/work/commission-settlement-model.md`
 * ("Final decisions for delivery", "Driver cash", "Failed deliveries");
 * arithmetic: `drivers/utils/driver-cash.util.ts`.
 *
 * Each lifecycle step is ONE transaction: the status claim, the commission
 * decision, the cash record and the frozen driver instruction commit together
 * or not at all. The status filter on the claim is what makes a retried or
 * concurrent request a no-op rather than a second payment.
 */
@Injectable()
export class DriverCashService {
  private readonly logger = new Logger(DriverCashService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(DriverDeliveryCash.name)
    private readonly cashModel: Model<DriverDeliveryCashDocument>,
    @InjectModel(DriverCashHandover.name)
    private readonly handoverModel: Model<DriverCashHandoverDocument>,
    @InjectModel(DriverFloatMovement.name)
    private readonly floatModel: Model<DriverFloatMovementDocument>,
    @InjectModel(Payment.name) private readonly paymentModel: Model<PaymentDocument>,
    private readonly commissionService: CommissionService,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
  ) {}

  /**
   * Where a failed delivery's reservation goes, following its commission (see
   * "Failed deliveries" in the commission-settlement model): food back with
   * the merchant undoes the sale, so the stock is available again; food lost
   * leaves the sale standing, so it is sold; a pending recovery leaves it
   * reserved until an admin resolves it, which then does one of the two.
   * Called only after the claim that makes the step happen once.
   */
  private async settleFailedStock(
    order: OrderDocument,
    recovery: DeliveryRecovery,
    session: ClientSession,
  ): Promise<void> {
    if (recovery === 'RETURNED_TO_MERCHANT') {
      await releaseReservation(this.offerModel, order.items, session);
    } else if (recovery === 'UNRECOVERABLE') {
      await moveReservedToSold(this.offerModel, order.items, session);
    }
  }

  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Who collects at the door. Stored at creation for new orders
   * (`paymentControl`); the fallback reads how the order was paid only for a
   * delivery created before that field existed, where it is the same record.
   * An online order is never one a driver collects, so never PAID at the door.
   */
  private deliveryMethod(order: OrderDocument): DeliveryPaymentMethod {
    if (order.paymentControl) {
      return order.paymentControl.collector === 'PAYMENT_GATEWAY' ? 'online' : 'pay_on_delivery';
    }
    return isOnlinePaymentOrder(order) ? 'online' : 'pay_on_delivery';
  }

  // ─── 0. Accept: claim the order, lock what the store is paid ──────────────

  /**
   * CONFIRMED -> DRIVER_ASSIGNED for this driver, and what he will pay the
   * store at pickup locked onto the order (`order.storePayLock`), in one
   * transaction: an order is never held without its figure, and two accepts
   * on one store never lock the same part of its round
   * (`CommissionService.lockStorePay`).
   *
   * The claim's filter carries `driverId: null`, so two drivers racing for one
   * order cannot both win.
   *
   * @returns the claimed order with its lock, or null when it was not
   *          claimable (taken, cancelled, not a delivery).
   */
  async onAccept(orderId: string, driverId: string): Promise<OrderDocument | null> {
    const claimed = await this.inTransaction(async session => {
      const now = new Date();
      const order = await this.orderModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(orderId),
          driverId: null,
          status: OrderStatus.CONFIRMED,
          deliveryMode: 'delivery',
        },
        {
          $set: {
            driverId: new Types.ObjectId(driverId),
            status: OrderStatus.DRIVER_ASSIGNED,
            driverAssignedAt: now,
          },
        },
        { new: true, session },
      );
      if (!order) {
        return null;
      }

      const storeId = order.establishmentId as Types.ObjectId | null | undefined;
      const lock = await this.commissionService.lockStorePay(
        {
          orderId: order._id.toString(),
          establishmentId: storeId ?? null,
          subtotal: order.pricing.subtotal,
          controlledBy: order.paymentControl?.controlledBy,
        },
        now,
        session,
      );
      const storePayLock = { ...lock, lockedAt: now };
      await this.orderModel.updateOne({ _id: order._id }, { $set: { storePayLock } }, { session });
      order.storePayLock = storePayLock;
      return order;
    });

    return claimed;
  }

  // ─── 1. Merchant pickup: decide, freeze, pay the merchant ─────────────────

  /**
   * DRIVER_ASSIGNED -> OUT_FOR_DELIVERY. Decides NORMAL / SETTLEMENT, freezes
   * every figure the driver needs, and records the merchant payment from the
   * float - once. The returned instruction is what the driver app shows.
   */
  async onMerchantPickup(
    orderId: string,
    driverId: string,
  ): Promise<{ order: OrderDocument; instruction: DriverInstruction }> {
    const result = await this.inTransaction(async session => {
      const now = new Date();
      const order = await this.orderModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(orderId),
          driverId: new Types.ObjectId(driverId),
          status: OrderStatus.DRIVER_ASSIGNED,
        },
        { $set: { status: OrderStatus.OUT_FOR_DELIVERY, driverPickedUpAt: now } },
        { new: true, session },
      );
      if (!order) {
        throw new NotFoundException(appError('DRIVER_ORDER_NOT_YOURS'));
      }

      /*
       * Delivery is never on the pre-cutoff engine's path (it only ever ran
       * for online pickups), so `legacyEligible` is false: before the cutoff
       * this returns null and the order is NORMAL at the full subtotal.
       *
       * The figure locked at accept is the one settled, so the driver pays the
       * store what he was shown (`order.storePayLock`).
       */
      const lockedSettlement = order.storePayLock?.settlement;
      const commission = await this.commissionService.applyForOrder(
        {
          establishmentId: order.establishmentId as Types.ObjectId,
          merchantId: order.merchantId as Types.ObjectId,
          orderId: order._id,
          subtotal: order.pricing.subtotal,
          controlledBy: order.paymentControl?.controlledBy,
          appliedAt: now,
          legacyEligible: false,
          ...(lockedSettlement !== undefined ? { lockedSettlement } : {}),
        },
        session,
      );

      const cash = buildMerchantPickupCash({
        paymentMethod: this.deliveryMethod(order),
        subtotal: order.pricing.subtotal,
        total: order.pricing.total,
        deliveryFee: order.pricing.deliveryFee,
        driverEarnings: order.driverEarnings ?? 0,
        platformDeliveryCommission: order.platformDeliveryCommission ?? 0,
        commission: commission ?? {
          kind: 'NORMAL',
          settled: 0,
          merchantAmount: order.pricing.subtotal,
        },
      });

      const { instruction: figures, ...record } = cash;
      await this.cashModel.create(
        [
          {
            ...record,
            orderId: order._id,
            driverId: new Types.ObjectId(driverId),
            establishmentId: order.establishmentId,
            paidToMerchantAt: now,
          },
        ],
        { session },
      );

      const instruction: DriverInstruction = { ...figures, frozenAt: now };
      await this.orderModel.updateOne(
        { _id: order._id, driverInstruction: { $exists: false } },
        { $set: { driverInstruction: instruction } },
        { session },
      );
      order.driverInstruction = instruction;

      return { order, instruction };
    });

    return result;
  }

  // ─── 2. Delivery: the customer's code at the door ─────────────────────────

  /** The order as this driver's deliver call may read it; another driver's is null. */
  private async readOwnDelivery(orderId: string, driverId: string): Promise<OrderDocument | null> {
    const order = await this.orderModel
      .findOne({ _id: new Types.ObjectId(orderId), driverId: new Types.ObjectId(driverId) })
      .select(
        'status pickupLocked pickupDetails.pickupCode paymentControl paymentProvider paymentDetails.method',
      )
      .lean<OrderDocument>();
    return order;
  }

  /** This driver's right code on an order already delivered: their own retry. */
  private static isRepeatedDelivery(order: OrderDocument | null, deliveryCode: string): boolean {
    return (
      order?.status === OrderStatus.DELIVERED && order.pickupDetails.pickupCode === deliveryCode
    );
  }

  /**
   * The answers before the claim, in the order a caller may learn them: an
   * order that is not this driver's, or not out for delivery, is "not yours"
   * (another driver learns nothing, and nothing is counted); a locked order is
   * DELIVERY_LOCKED; a wrong code counts one attempt (five lock the order,
   * shared with the pickup code) and is DELIVERY_CODE_INVALID, except the
   * attempt that reaches the lock, which answers DELIVERY_LOCKED itself.
   */
  private async assertDeliveryCode(
    order: OrderDocument | null,
    orderId: string,
    driverId: string,
    deliveryCode: string,
  ): Promise<DeliveryPaymentMethod> {
    if (order?.status !== OrderStatus.OUT_FOR_DELIVERY) {
      throw new NotFoundException(appError('DRIVER_ORDER_NOT_YOURS'));
    }
    if (order.pickupLocked) {
      throw new ForbiddenException(appError('DELIVERY_LOCKED'));
    }
    // Never logged: the code is what proves the customer received the order.
    if (order.pickupDetails.pickupCode !== deliveryCode) {
      const counted = await recordFailedCodeAttempt(this.orderModel, orderId);
      const tally = counted
        ? ` (${counted.attempts}/${MAX_FAILED_CODE_ATTEMPTS}${counted.locked ? ', locked' : ''})`
        : '';
      this.logger.warn(`Wrong delivery code for order ${orderId} by driver ${driverId}${tally}`);
      throw isLockedAfterAttempt(counted)
        ? new ForbiddenException(appError('DELIVERY_LOCKED'))
        : new BadRequestException(appError('DELIVERY_CODE_INVALID'));
    }
    return this.deliveryMethod(order);
  }

  /**
   * OUT_FOR_DELIVERY -> DELIVERED, only with the code the customer shows the
   * driver at the door (owner rule, 2026-11-04). The driver always collects
   * the full amount due, so the collection is recorded as exactly that,
   * confirmed; a cash order is PAID in the same order update, as a cash pickup
   * is in `OrdersService.confirmPickup`.
   *
   * Idempotent for this driver with the right code: a lost response or a double
   * tap gets a success, and everything the delivery does happens once. The
   * claim's filter holds the code, the lock and the status together, so what
   * lands after the checks still wins, and a call that loses the claim wrote
   * nothing and answers for what the order is now.
   *
   * @returns true when this call delivered the order, false when it already was.
   */
  async onDelivered(orderId: string, driverId: string, deliveryCode: string): Promise<boolean> {
    const current = await this.readOwnDelivery(orderId, driverId);
    if (DriverCashService.isRepeatedDelivery(current, deliveryCode)) {
      return false;
    }
    const method = await this.assertDeliveryCode(current, orderId, driverId, deliveryCode);

    const deliveredNow = await this.inTransaction(async session => {
      const delivered = await this.orderModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(orderId),
          driverId: new Types.ObjectId(driverId),
          status: OrderStatus.OUT_FOR_DELIVERY,
          'pickupDetails.pickupCode': deliveryCode,
          pickupLocked: { $ne: true },
        },
        {
          $set: {
            status: OrderStatus.DELIVERED,
            deliveredAt: new Date(),
            ...(method === 'pay_on_delivery' && { paymentStatus: OrderPaymentStatus.PAID }),
          },
        },
        { new: true, session },
      );
      if (!delivered) {
        return false;
      }

      // The sale is complete: what the order reserved is now sold, once -
      // a retried or concurrent call found no OUT_FOR_DELIVERY order above.
      await moveReservedToSold(this.offerModel, delivered.items, session);

      const record = await this.cashModel
        .findOne({ orderId: delivered._id, status: 'EXPECTED' })
        .session(session);

      if (!record) {
        // Picked up before driver cash existed: nothing to reconcile.
        this.logger.warn(`No driver cash record for delivered order ${orderId}`);
      } else {
        // The full amount due, confirmed: a delivered order is the proof the
        // customer paid it at the door (0 for an online order).
        let resolved;
        try {
          resolved = recordCollection(
            record.toObject() as DeliveryCashFigures,
            record.expectedCash,
          );
        } catch (error) {
          throw new BadRequestException(appError('DRIVER_CASH_MISMATCH'), { cause: error });
        }
        await this.cashModel.updateOne(
          { _id: record._id, status: 'EXPECTED' },
          {
            $set: {
              collectedCash: resolved.collectedCash,
              collectionConfirmedByDriver: true,
              shortfall: resolved.shortfall,
              dueToTftw: resolved.dueToTftw,
              outstandingCash: resolved.outstandingCash,
              status: resolved.status,
              collectedAt: new Date(),
            },
          },
          { session },
        );
      }

      // TFTW has now earned the online payment for this order. No payout
      // entry: the driver already paid the merchant at pickup.
      await this.paymentModel.updateOne(
        { orderId: delivered._id, status: PaymentStatus.HELD },
        { $set: { status: PaymentStatus.EARNED, earnedAt: new Date() } },
        { session },
      );

      return true;
    });

    if (deliveredNow) {
      return true;
    }

    // The claim lost: another call delivered it, a lock landed, or it moved on.
    const now = await this.readOwnDelivery(orderId, driverId);
    if (DriverCashService.isRepeatedDelivery(now, deliveryCode)) {
      return false;
    }
    throw now?.pickupLocked
      ? new ForbiddenException(appError('DELIVERY_LOCKED'))
      : new NotFoundException(appError('DRIVER_ORDER_NOT_YOURS'));
  }

  // ─── 3. Failed delivery ───────────────────────────────────────────────────

  /**
   * OUT_FOR_DELIVERY -> CANCELLED, with the cash, the sale and the stock
   * settled for the recovery chosen.
   *
   * @param inTransaction more work that must commit with the failure or not at
   *        all (the driver report row); it runs last, inside the transaction,
   *        with the cancelled order.
   */
  async onFailed(
    orderId: string,
    driverId: string,
    input: { reason: DeliveryFailureReason; recovery: DeliveryRecovery; notes?: string },
    inTransaction?: (failed: OrderDocument, session: ClientSession) => Promise<void>,
  ): Promise<OrderDocument> {
    const faultParty = FAULT_PARTY[input.reason];
    if (faultParty === 'MERCHANT' && input.recovery !== 'RETURNED_TO_MERCHANT') {
      throw new BadRequestException(appError('DRIVER_MERCHANT_FAULT_RETURN'));
    }

    const order = await this.inTransaction(async session => {
      const now = new Date();
      const failed = await this.orderModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(orderId),
          driverId: new Types.ObjectId(driverId),
          status: OrderStatus.OUT_FOR_DELIVERY,
        },
        {
          $set: {
            status: OrderStatus.CANCELLED,
            cancelledAt: now,
            deliveryFailure: {
              reason: input.reason,
              faultParty,
              recovery: input.recovery,
              ...(input.notes ? { notes: input.notes } : {}),
              recordedAt: now,
              recordedBy: new Types.ObjectId(driverId),
            },
          },
        },
        { new: true, session },
      );
      if (!failed) {
        throw new NotFoundException(appError('DRIVER_ORDER_NOT_YOURS'));
      }

      const record = await this.cashModel
        .findOne({ orderId: failed._id, status: 'EXPECTED' })
        .session(session);
      if (record) {
        const resolved = recordFailure(record.toObject() as DeliveryCashFigures, {
          faultParty,
          recovery: input.recovery,
        });
        await this.cashModel.updateOne(
          { _id: record._id, status: 'EXPECTED' },
          {
            $set: {
              collectedCash: 0,
              merchantReturnedCash: resolved.merchantReturnedCash,
              driverKeeps: resolved.driverKeeps,
              dueToTftw: resolved.dueToTftw,
              outstandingCash: resolved.outstandingCash,
              lossAmount: resolved.lossAmount,
              status: 'FAILED',
              recovery: input.recovery,
            },
          },
          { session },
        );
      }

      if (input.recovery === 'RETURNED_TO_MERCHANT') {
        await this.undoSale(failed, session);
      }
      await this.settleFailedStock(failed, input.recovery, session);
      if (inTransaction) {
        await inTransaction(failed, session);
      }

      return failed;
    });

    return order;
  }

  /**
   * Admin, later: what happened to food left RECOVERABLE_PENDING.
   */
  async resolveFailedRecovery(
    orderId: string,
    recovery: 'RETURNED_TO_MERCHANT' | 'UNRECOVERABLE',
  ): Promise<void> {
    await this.inTransaction(async session => {
      const order = await this.orderModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(orderId),
          'deliveryFailure.recovery': 'RECOVERABLE_PENDING',
        },
        { $set: { 'deliveryFailure.recovery': recovery } },
        { new: true, session },
      );
      if (!order) {
        throw new NotFoundException(appError('DRIVER_NO_PENDING_RECOVERY'));
      }

      const record = await this.cashModel
        .findOne({ orderId: order._id, status: 'FAILED' })
        .session(session);
      if (record) {
        const resolved = resolveRecovery(
          { ...(record.toObject() as DeliveryCashFigures), recovery: 'RECOVERABLE_PENDING' },
          recovery,
        );
        await this.cashModel.updateOne(
          { _id: record._id, merchantReturnedCash: 0, lossAmount: 0 },
          {
            $set: {
              recovery,
              merchantReturnedCash: resolved.merchantReturnedCash,
              dueToTftw: resolved.dueToTftw,
              outstandingCash: resolved.outstandingCash,
              lossAmount: resolved.lossAmount,
            },
          },
          { session },
        );
      }

      if (recovery === 'RETURNED_TO_MERCHANT') {
        await this.undoSale(order, session);
      }
      await this.settleFailedStock(order, recovery, session);
    });
  }

  /** The merchant took the food back: the sale, and its commission, never happened. */
  private async undoSale(order: OrderDocument, session: ClientSession): Promise<void> {
    await this.commissionService.reverseForOrder(
      {
        establishmentId: order.establishmentId as Types.ObjectId,
        merchantId: order.merchantId as Types.ObjectId,
        orderId: order._id,
        subtotal: order.pricing.subtotal,
      },
      1,
      session,
    );
  }

  // ─── 4. Float and handovers (admin) ───────────────────────────────────────

  async moveFloat(input: {
    driverId: string;
    type: 'ISSUED' | 'RETURNED';
    amount: number;
    actorId: string;
    reason?: string;
  }): Promise<{ float: number }> {
    if (!isValidObjectId(input.driverId)) {
      throw new BadRequestException(appError('DRIVER_UNKNOWN'));
    }
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new BadRequestException(appError('AMOUNT_ABOVE_ZERO'));
    }

    const float = await this.inTransaction(async session => {
      const current = await this.currentFloat(input.driverId, session);
      if (input.type === 'RETURNED' && input.amount > current) {
        throw new BadRequestException(
          appError('DRIVER_FLOAT_INSUFFICIENT', { amount: String(current.toFixed(3)) }),
        );
      }
      await this.floatModel.create(
        [
          {
            driverId: new Types.ObjectId(input.driverId),
            type: input.type,
            amount: round3(input.amount),
            actorId: new Types.ObjectId(input.actorId),
            at: new Date(),
            ...(input.reason ? { reason: input.reason } : {}),
          },
        ],
        { session },
      );
      return round3(current + (input.type === 'ISSUED' ? input.amount : -input.amount));
    });

    return { float };
  }

  private async currentFloat(driverId: string, session?: ClientSession): Promise<number> {
    const rows = await this.floatModel
      .aggregate<{ _id: string; total: number }>([
        { $match: { driverId: new Types.ObjectId(driverId) } },
        { $group: { _id: '$type', total: { $sum: '$amount' } } },
      ])
      .session(session ?? null);
    const issued = rows.find(r => r._id === 'ISSUED')?.total ?? 0;
    const returned = rows.find(r => r._id === 'RETURNED')?.total ?? 0;
    return round3(issued - returned);
  }

  /**
   * One counted handover. `amount > 0`: the driver handed TFTW cash.
   * `amount < 0`: TFTW paid the driver (float replenishment and the driver's
   * share on online deliveries). Allocated oldest first; the remainder is
   * recorded on the batch, never dropped.
   */
  async recordHandover(input: {
    driverId: string;
    amount: number;
    receivedBy: string;
    notes?: string;
  }): Promise<DriverCashHandoverDocument> {
    if (!isValidObjectId(input.driverId)) {
      throw new BadRequestException(appError('DRIVER_UNKNOWN'));
    }
    if (!Number.isFinite(input.amount) || input.amount === 0) {
      throw new BadRequestException(appError('AMOUNT_REQUIRED'));
    }

    const batch = await this.inTransaction(async session => {
      const open = await this.cashModel
        .find({
          driverId: new Types.ObjectId(input.driverId),
          status: { $in: ['COLLECTED', 'SHORT', 'PARTIALLY_HANDED_OVER', 'FAILED'] },
          outstandingCash: { $ne: 0 },
        })
        .sort({ paidToMerchantAt: 1, _id: 1 })
        .session(session);

      const { allocations, unallocated } = allocateHandover(
        open.map(r => ({
          id: r._id.toString(),
          outstandingCash: r.outstandingCash,
          status: r.status,
        })),
        input.amount,
      );

      const batchId = randomUUID();
      const now = new Date();
      const byId = new Map(open.map(r => [r._id.toString(), r]));

      for (const allocation of allocations) {
        const before = byId.get(allocation.id);
        // Guarded on the outstanding amount read above, so a concurrent batch
        // can never allocate the same cash twice.
        const updated = await this.cashModel.updateOne(
          { _id: new Types.ObjectId(allocation.id), outstandingCash: before?.outstandingCash },
          {
            $set: {
              outstandingCash: allocation.outstandingAfter,
              status: allocation.status,
              handoverBatchId: batchId,
              ...(allocation.outstandingAfter === 0 ? { handedOverAt: now } : {}),
            },
            $inc: { handedOverCash: allocation.amount },
            $push: { handoverBatchIds: batchId },
          },
          { session },
        );
        if (updated.modifiedCount !== 1) {
          throw new BadRequestException(appError('DRIVER_CASH_CHANGED'));
        }
      }

      const [created] = await this.handoverModel.create(
        [
          {
            batchId,
            driverId: new Types.ObjectId(input.driverId),
            amount: round3(input.amount),
            receivedBy: new Types.ObjectId(input.receivedBy),
            receivedAt: now,
            allocations: allocations.map(a => ({
              orderId: byId.get(a.id)?.orderId,
              amount: a.amount,
            })),
            unallocated,
            ...(input.notes ? { notes: input.notes } : {}),
          },
        ],
        { session },
      );
      return created as DriverCashHandoverDocument;
    });

    return batch;
  }

  // ─── 5. Reconciliation (admin) ────────────────────────────────────────────

  async reconciliation(query: { from?: Date; to?: Date; driverId?: string } = {}) {
    const match: Record<string, unknown> = {};
    if (query.from || query.to) {
      match['paidToMerchantAt'] = {
        ...(query.from ? { $gte: query.from } : {}),
        ...(query.to ? { $lte: query.to } : {}),
      };
    }
    if (query.driverId) {
      if (!isValidObjectId(query.driverId)) {
        throw new BadRequestException(appError('DRIVER_UNKNOWN'));
      }
      match['driverId'] = new Types.ObjectId(query.driverId);
    }

    const staleBefore = new Date(Date.now() - STALE_COLLECTION_HOURS * 60 * 60 * 1000);

    const drivers = await this.cashModel.aggregate<ReconciliationRow>([
      { $match: match },
      {
        $group: {
          _id: '$driverId',
          orders: { $sum: 1 },
          paidToMerchant: { $sum: '$paidToMerchant' },
          expectedCash: { $sum: '$expectedCash' },
          collectedCash: { $sum: { $ifNull: ['$collectedCash', 0] } },
          handedOverCash: { $sum: '$handedOverCash' },
          driverKeeps: { $sum: '$driverKeeps' },
          tftwDeliveryRevenue: { $sum: '$tftwDeliveryRevenue' },
          tftwSettlement: { $sum: '$tftwSettlement' },
          lossAmount: { $sum: '$lossAmount' },
          shortfall: { $sum: '$shortfall' },
          owedByDriver: {
            $sum: { $cond: [{ $gt: ['$outstandingCash', 0] }, '$outstandingCash', 0] },
          },
          owedToDriver: {
            $sum: { $cond: [{ $lt: ['$outstandingCash', 0] }, { $abs: '$outstandingCash' }, 0] },
          },
          shortCount: { $sum: { $cond: [{ $eq: ['$status', 'SHORT'] }, 1, 0] } },
          failedCount: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } },
          awaitingDelivery: { $sum: { $cond: [{ $eq: ['$status', 'EXPECTED'] }, 1, 0] } },
          // Collected from the merchant, never delivered nor reported failed.
          staleUndelivered: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$status', 'EXPECTED'] },
                    { $lt: ['$paidToMerchantAt', staleBefore] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          unconfirmedCollections: {
            $sum: { $cond: [{ $eq: ['$collectionConfirmedByDriver', false] }, 1, 0] },
          },
          staleCollections: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $in: ['$status', ['COLLECTED', 'SHORT', 'PARTIALLY_HANDED_OVER']] },
                    { $lt: ['$collectedAt', staleBefore] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      { $sort: { owedByDriver: -1 } },
    ]);

    /*
     * Failed deliveries still waiting for a decision on the food. One query for
     * every driver in the report, grouped in memory - never one per driver.
     */
    const pending = await this.cashModel
      .find({ ...match, status: 'FAILED', recovery: 'RECOVERABLE_PENDING' })
      .select('orderId driverId paidToMerchant paymentMethod paidToMerchantAt')
      .sort({ paidToMerchantAt: 1 })
      .lean();
    const pendingByDriver = new Map<string, PendingRecovery[]>();
    for (const p of pending) {
      const key = p.driverId.toString();
      const list = pendingByDriver.get(key) ?? [];
      list.push({
        orderId: p.orderId.toString(),
        paidToMerchant: p.paidToMerchant,
        paymentMethod: p.paymentMethod,
        since: p.paidToMerchantAt,
      });
      pendingByDriver.set(key, list);
    }

    const rows = await Promise.all(
      drivers.map(async d => {
        const [float, unallocatedBatches] = await Promise.all([
          this.currentFloat(d._id.toString()),
          this.handoverModel.countDocuments({ driverId: d._id, unallocated: { $ne: 0 } }),
        ]);
        const r = (v: number) => round3(v);
        const flags: string[] = [];
        if (d.shortCount > 0) {
          flags.push('SHORT_COLLECTION');
        }
        if (d.unconfirmedCollections > 0) {
          flags.push('UNCONFIRMED_COLLECTION');
        }
        if (d.staleCollections > 0) {
          flags.push('STALE_COLLECTION');
        }
        if (d.staleUndelivered > 0) {
          flags.push('STALE_UNDELIVERED');
        }
        if (d.failedCount > 0) {
          flags.push('FAILED_DELIVERY');
        }
        if (unallocatedBatches > 0) {
          flags.push('UNALLOCATED_HANDOVER');
        }
        if (r(d.collectedCash) !== r(d.expectedCash) && d.awaitingDelivery === 0) {
          flags.push('EXPECTED_COLLECTED_MISMATCH');
        }
        return {
          driverId: d._id.toString(),
          orders: d.orders,
          expectedCash: r(d.expectedCash),
          collectedCash: r(d.collectedCash),
          handedOverCash: r(d.handedOverCash),
          outstandingOwedByDriver: r(d.owedByDriver),
          outstandingOwedToDriver: r(d.owedToDriver),
          paidToMerchant: r(d.paidToMerchant),
          foodMoneyCollected: r(
            Math.max(0, d.collectedCash - d.driverKeeps - d.tftwDeliveryRevenue),
          ),
          driverDeliveryEarnings: r(d.driverKeeps),
          tftwDeliveryRevenue: r(d.tftwDeliveryRevenue),
          tftwCommissionSettlement: r(d.tftwSettlement),
          lossAmount: r(d.lossAmount),
          shortfall: r(d.shortfall),
          float,
          /** What the driver should physically hold: TFTW's float + what they owe - what TFTW owes them. */
          cashDriverShouldHold: r(float + d.owedByDriver - d.owedToDriver),
          unallocatedHandovers: unallocatedBatches,
          pendingRecoveries: pendingByDriver.get(d._id.toString()) ?? [],
          flags,
        };
      }),
    );

    const sum = (key: keyof (typeof rows)[number]) =>
      round3(rows.reduce((total, row) => total + (row[key] as number), 0));

    return {
      window: { from: query.from ?? null, to: query.to ?? null },
      totals: {
        expectedCash: sum('expectedCash'),
        collectedCash: sum('collectedCash'),
        handedOverCash: sum('handedOverCash'),
        outstandingOwedByDriver: sum('outstandingOwedByDriver'),
        outstandingOwedToDriver: sum('outstandingOwedToDriver'),
        driverDeliveryEarnings: sum('driverDeliveryEarnings'),
        tftwDeliveryRevenue: sum('tftwDeliveryRevenue'),
        tftwCommissionSettlement: sum('tftwCommissionSettlement'),
        lossAmount: sum('lossAmount'),
      },
      drivers: rows,
    };
  }
}

/** A failed delivery whose food outcome an admin still has to decide. */
export interface PendingRecovery {
  orderId: string;
  paidToMerchant: number;
  paymentMethod: 'pay_on_delivery' | 'online';
  since: Date;
}

interface ReconciliationRow {
  _id: Types.ObjectId;
  orders: number;
  paidToMerchant: number;
  expectedCash: number;
  collectedCash: number;
  handedOverCash: number;
  driverKeeps: number;
  tftwDeliveryRevenue: number;
  tftwSettlement: number;
  lossAmount: number;
  shortfall: number;
  owedByDriver: number;
  owedToDriver: number;
  shortCount: number;
  failedCount: number;
  awaitingDelivery: number;
  staleUndelivered: number;
  unconfirmedCollections: number;
  staleCollections: number;
}
