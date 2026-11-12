import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import { parseCommissionCutoff } from '../../config/commission-cutoff.util';
import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Order, OrderDocument, OrderStatus } from '../../orders/schemas/order.schema';
import {
  clampCollecting,
  decideCommission,
  decideStorePayLock,
  type CommissionKind,
  type ControlledBy,
  type StorePayLock,
} from '../../orders/utils/commission-model.util';
import { calculateCommissionSettlement } from '../../orders/utils/order-pricing.util';
import {
  PlatformTransaction,
  PlatformTransactionDocument,
} from '../schemas/platform-transaction.schema';
import {
  CommissionLedger,
  CommissionLedgerDocument,
  CommissionLedgerType,
} from '../schemas/commission-ledger.schema';

/** Identifies an order's commission rows. Enough to reverse them. */
export interface CommissionOrderRef {
  establishmentId: Types.ObjectId;
  merchantId: Types.ObjectId;
  orderId: Types.ObjectId;
  /** Food subtotal. Never `pricing.total`. */
  subtotal: number;
}

export interface ApplyCommissionInput extends CommissionOrderRef {
  /**
   * `order.paymentControl.controlledBy`, stored at creation. `undefined` only
   * for an order that predates the field and missed the backfill - the new
   * model refuses to guess for it.
   */
  controlledBy: ControlledBy | undefined;
  /**
   * The instant the order completed (pickup) or the driver collected it from
   * the merchant (delivery). Tested against COMMISSION_MODEL_EFFECTIVE_AT and
   * stored as `order.commission.appliedAt`.
   */
  appliedAt: Date;
  /**
   * Whether the pre-cutoff engine would have run for this order: an online
   * payment HELD at pickup confirmation. Before the cutoff nothing else ever
   * accrued, and nothing else must start to.
   */
  legacyEligible: boolean;
  /**
   * `order.storePayLock.settlement`: what the driver was told at accept goes
   * to the settlement. Settled exactly (`decideCommission`). Absent on orders
   * accepted before locks existed.
   */
  lockedSettlement?: number;
}

/** One order to quote or lock (`CommissionService.quoteStorePay` / `lockStorePay`). */
export interface EstimateOrderInput {
  orderId: string;
  /** `null`: the store no longer exists (populated as null); never read. */
  establishmentId: Types.ObjectId | null;
  /** Food subtotal. Never `pricing.total`. */
  subtotal: number;
  /** `order.paymentControl?.controlledBy`; undefined is never guessed. */
  controlledBy: ControlledBy | undefined;
}

/** A store's balance and open round, as the quote and the lock read them. */
interface StoreBalance {
  _id: Types.ObjectId;
  commissionDue?: number;
  commissionCollecting?: number;
}

/** What an application decided - the same shape for both engines. */
export interface CommissionOutcome {
  model: 'LEGACY' | 'V2';
  kind: CommissionKind;
  controlledBy?: ControlledBy;
  accrued: number;
  settled: number;
  merchantAmount: number;
  dueBefore: number;
  dueAfter: number;
  /** The open collection round before and after (`Establishment.commissionCollecting`). */
  collectingBefore: number;
  collectingAfter: number;
}

/**
 * Moves a merchant's outstanding commission balance and records why.
 *
 * ## The model
 *
 * Every order accrues the platform's 19% into `Establishment.commissionDue`.
 * The debt is collected in rounds through TFTW-controlled orders
 * (`Establishment.commissionCollecting`, see `decideCommission`): the driver
 * pays the store less at pickup, or TFTW keeps part of an online payment.
 * Take rate is 19% of every sale; only the shape of collection varies.
 *
 * ## Concurrency
 *
 * The balance cannot be a bare `$inc`, because the settlement depends on its
 * current value. Every mutation therefore runs **inside the caller's
 * transaction**, where MongoDB's snapshot isolation turns a concurrent write
 * into a conflict the transaction retries. A `session` is mandatory rather than
 * optional for exactly that reason.
 *
 * ## Idempotency
 *
 * PM2 runs one worker per core and the pickup path can be retried, so the same
 * order may arrive twice. The unique `(orderId, type)` index on the ledger is
 * the guard: a duplicate key is the losing worker's normal path, and
 * {@link applyForOrder} returns `null` for it rather than throwing.
 */
@Injectable()
export class CommissionService {
  private readonly logger = new Logger(CommissionService.name);

  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(CommissionLedger.name)
    private readonly ledgerModel: Model<CommissionLedgerDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(PlatformTransaction.name)
    private readonly platformTxModel: Model<PlatformTransactionDocument>,
    private readonly configService: ConfigService,
  ) {}

  /**
   * The configured cutoff, or `null` when unset (allowed outside production,
   * where it leaves the new model inactive). Read per call so a restart with a
   * new value never leaves a stale instant cached.
   */
  private cutoff(): Date | null {
    return parseCommissionCutoff(this.configService.get<string>('COMMISSION_MODEL_EFFECTIVE_AT'));
  }

  /** Whether the new model governs an order applied at this instant. */
  isModelActiveAt(appliedAt: Date): boolean {
    const cutoff = this.cutoff();
    return cutoff !== null && appliedAt.getTime() >= cutoff.getTime();
  }

  /**
   * What a driver accepting each order now would pay its store
   * (`decideStorePayLock`): the store's round, less what its orders already
   * held by drivers locked. This is the figure `lockStorePay` locks if he
   * accepts now; the pool and the order detail show it.
   *
   * Each order is quoted as the next one its store hands over, so two orders
   * of one store in the pool are each quoted on the same round left.
   *
   * The whole subtotal when the model is not active at `now` (delivery never
   * ran the pre-cutoff engine), when the order has no `paymentControl` (never
   * guessed, as at pickup) or when its store is missing. One `$in` read of the
   * stores and one of their held orders, and none when the model is inactive.
   *
   * @returns order id -> what the driver pays the store, for every order passed
   */
  async quoteStorePay(
    orders: ReadonlyArray<EstimateOrderInput>,
    now: Date = new Date(),
  ): Promise<Map<string, StorePayLock>> {
    const quotes = this.subtotalQuotes(orders);
    const decidable = orders.flatMap(order =>
      order.controlledBy !== undefined && order.establishmentId !== null
        ? [{ ...order, establishmentId: order.establishmentId }]
        : [],
    );
    if (decidable.length === 0 || !this.isModelActiveAt(now)) {
      return quotes;
    }

    const ids = [
      ...new Map(decidable.map(o => [o.establishmentId.toString(), o.establishmentId])).values(),
    ];
    const [stores, reserved] = await Promise.all([
      this.establishmentModel
        .find({ _id: { $in: ids } })
        .select('commissionDue commissionCollecting')
        .lean<StoreBalance[]>(),
      this.reservedByStore(ids),
    ]);
    const storeById = new Map(stores.map(store => [store._id.toString(), store]));

    for (const order of decidable) {
      const store = storeById.get(order.establishmentId.toString());
      if (!store) {
        continue;
      }
      quotes.set(
        order.orderId,
        decideStorePayLock({
          subtotal: order.subtotal,
          commissionDue: store.commissionDue ?? 0,
          commissionCollecting: store.commissionCollecting ?? 0,
          reserved: reserved.get(order.establishmentId.toString()) ?? 0,
          controlledBy: order.controlledBy as ControlledBy,
        }),
      );
    }
    return quotes;
  }

  /**
   * Every order quoted its whole subtotal, nothing to the settlement: what
   * `quoteStorePay` starts from, and what a caller falls back to when that
   * read fails.
   */
  subtotalQuotes(orders: ReadonlyArray<EstimateOrderInput>): Map<string, StorePayLock> {
    return new Map(
      orders.map(order => [order.orderId, { payStore: this.round(order.subtotal), settlement: 0 }]),
    );
  }

  /**
   * Locks what the driver who just claimed this order pays its store, inside
   * the accept's transaction (`DriverCashService.onAccept`), from the store's
   * round less what its other held orders locked (`decideStorePayLock`). The
   * caller stores the result on the order (`order.storePayLock`).
   *
   * Two accepts on one store serialize: the store's `payLockSeq` is bumped in
   * the same transaction, so the second accept's write conflicts and
   * `withTransaction` retries it on a snapshot that sees the first lock. The
   * claimed order itself is never counted as held.
   *
   * Nothing settles (the whole subtotal, no store read or write) when the
   * model is not active at `now`, when TFTW does not control the order's
   * payment (merchant-controlled, or no `paymentControl`: never guessed), or
   * when its store is missing: what pickup would then pay the store too.
   */
  async lockStorePay(
    order: EstimateOrderInput,
    now: Date,
    session: ClientSession,
  ): Promise<StorePayLock> {
    const whole: StorePayLock = { payStore: this.round(order.subtotal), settlement: 0 };
    if (
      order.controlledBy !== 'TFTW' ||
      order.establishmentId === null ||
      !this.isModelActiveAt(now)
    ) {
      return whole;
    }

    const store = await this.establishmentModel
      .findOneAndUpdate(
        { _id: order.establishmentId },
        { $inc: { payLockSeq: 1 } },
        { new: true, session, projection: { commissionDue: 1, commissionCollecting: 1 } },
      )
      .lean<StoreBalance>();
    if (!store) {
      return whole;
    }
    const reserved = await this.reservedByStore([order.establishmentId], {
      session,
      excludeOrderId: new Types.ObjectId(order.orderId),
    });
    const lock = decideStorePayLock({
      subtotal: order.subtotal,
      commissionDue: store.commissionDue ?? 0,
      commissionCollecting: store.commissionCollecting ?? 0,
      reserved: reserved.get(order.establishmentId.toString()) ?? 0,
      controlledBy: order.controlledBy,
    });
    return lock;
  }

  /**
   * What each store's orders held by drivers (DRIVER_ASSIGNED) locked of its
   * round: the sum of their `storePayLock.settlement`. Derived, never stored,
   * so every way an order leaves that status frees its part by itself.
   * Served by the `{ establishmentId, status, createdAt }` index.
   */
  private async reservedByStore(
    storeIds: Types.ObjectId[],
    options: { session?: ClientSession; excludeOrderId?: Types.ObjectId } = {},
  ): Promise<Map<string, number>> {
    const rows = await this.orderModel
      .aggregate<{ _id: Types.ObjectId; reserved: number }>([
        {
          $match: {
            establishmentId: { $in: storeIds },
            status: OrderStatus.DRIVER_ASSIGNED,
            'storePayLock.settlement': { $gt: 0 },
            ...(options.excludeOrderId ? { _id: { $ne: options.excludeOrderId } } : {}),
          },
        },
        { $group: { _id: '$establishmentId', reserved: { $sum: '$storePayLock.settlement' } } },
      ])
      .session(options.session ?? null);
    return new Map(rows.map(row => [row._id.toString(), this.round(row.reserved)]));
  }

  /** TND is quoted to three decimals. Matches `round()` in `order-pricing.util.ts`. */
  private round(value: number): number {
    return parseFloat(value.toFixed(3));
  }

  /**
   * Decides this order's commission once, moves the balance, writes the
   * ledger row and freezes the decision onto the order - all in the caller's
   * transaction.
   *
   * - At or after COMMISSION_MODEL_EFFECTIVE_AT: the new model
   *   (`decideCommission`) for every completed sale, cash or online.
   * - Before it: the pre-cutoff engine, and only where it always ran (an
   *   online payment HELD at pickup). Historical behaviour is kept exactly.
   *
   * @returns the outcome, or `null` when nothing applies or this order was
   *          already applied (the losing worker of a duplicate confirmation).
   */
  async applyForOrder(
    input: ApplyCommissionInput,
    session: ClientSession,
  ): Promise<CommissionOutcome | null> {
    if (await this.alreadyApplied(input.orderId, session)) {
      this.logger.debug(`Commission already applied for order ${input.orderId.toString()}`);
      return null;
    }

    const active = this.isModelActiveAt(input.appliedAt);
    if (!active && !input.legacyEligible) {
      return null;
    }
    if (active && input.controlledBy === undefined) {
      /*
       * Never guessed: the model forbids inferring control from the payment
       * method. The audit script reports post-cutoff orders missing
       * `order.commission`, which is where this surfaces.
       */
      this.logger.error(
        `Order ${input.orderId.toString()} has no paymentControl; commission not applied`,
      );
      return null;
    }

    const establishment = await this.establishmentModel
      .findById(input.establishmentId)
      .select('commissionDue commissionCollecting')
      .session(session);

    if (!establishment) {
      /*
       * An order cannot reference a missing establishment, so this is an
       * integrity failure rather than a user-reachable branch. Skipping is
       * safer than throwing: it would otherwise abort the whole pickup
       * transaction and block the customer over a bookkeeping row.
       */
      this.logger.error(
        `Establishment ${input.establishmentId.toString()} not found; commission not applied for order ${input.orderId.toString()}`,
      );
      return null;
    }

    /*
     * `?? 0` covers establishments stored before `commissionDue` existed. The
     * schema default handles documents Mongoose hydrates, but an aggregation or
     * a lean read elsewhere could still surface undefined, and `undefined + n`
     * is NaN - which would poison the balance permanently.
     */
    const currentDue = establishment.commissionDue ?? 0;
    const currentCollecting = establishment.commissionCollecting ?? 0;

    const outcome: CommissionOutcome = active
      ? this.decideV2(input, currentDue, currentCollecting)
      : this.decideLegacy(input, currentDue, currentCollecting);

    await this.establishmentModel.updateOne(
      { _id: input.establishmentId },
      {
        $set: {
          commissionDue: outcome.dueAfter,
          commissionCollecting: outcome.collectingAfter,
        },
      },
      { session },
    );

    await this.writeLedgerRows(input, outcome, session);
    await this.freezeOntoOrder(input, outcome, session);
    await this.bookPlatformRevenue(input, outcome, session);

    return outcome;
  }

  private decideV2(
    input: ApplyCommissionInput,
    currentDue: number,
    currentCollecting: number,
  ): CommissionOutcome {
    const decision = decideCommission({
      subtotal: input.subtotal,
      commissionDue: currentDue,
      commissionCollecting: currentCollecting,
      // Checked by applyForOrder before this is reached.
      controlledBy: input.controlledBy as ControlledBy,
      ...(input.lockedSettlement !== undefined ? { lockedSettlement: input.lockedSettlement } : {}),
    });
    return { model: 'V2', ...decision };
  }

  /**
   * The pre-cutoff engine: accrues AND may settle on the same order. It knows
   * no rounds; an open one is only kept within the new balance.
   */
  private decideLegacy(
    input: ApplyCommissionInput,
    currentDue: number,
    currentCollecting: number,
  ): CommissionOutcome {
    const legacy = calculateCommissionSettlement(input.subtotal, currentDue);
    const collectingBefore = clampCollecting(currentCollecting, currentDue);
    return {
      model: 'LEGACY',
      kind: legacy.settled > 0 ? 'SETTLEMENT' : 'NORMAL',
      ...(input.controlledBy ? { controlledBy: input.controlledBy } : {}),
      accrued: legacy.accrued,
      settled: legacy.settled,
      merchantAmount: legacy.merchantAmount,
      dueBefore: this.round(currentDue),
      dueAfter: legacy.commissionDueAfter,
      collectingBefore,
      collectingAfter: clampCollecting(collectingBefore, legacy.commissionDueAfter),
    };
  }

  /**
   * `order.commission` plus the two denormalised pricing fields every
   * earnings aggregation reads (the shared calculation in
   * merchant-sales.expressions.ts). Conditional on no decision being there
   * yet, so it can never overwrite a frozen one.
   */
  private async freezeOntoOrder(
    input: ApplyCommissionInput,
    outcome: CommissionOutcome,
    session: ClientSession,
  ): Promise<void> {
    await this.orderModel.updateOne(
      { _id: input.orderId, commission: { $exists: false } },
      {
        $set: {
          commission: { ...outcome, appliedAt: input.appliedAt },
          'pricing.merchantAmount': outcome.merchantAmount,
          'pricing.commissionSettled': outcome.settled,
        },
      },
      { session },
    );
  }

  /**
   * Reverses a refunded order: the accrual is undone, and any settlement taken
   * from it is restored to the balance.
   *
   * Both directions matter. Undoing only the accrual would leave the merchant
   * permanently short by whatever was settled from an order that no longer
   * exists; undoing only the settlement would hand him free commission.
   *
   * @param refundRatio 1 for a full refund, `refunded / subtotal` for a partial.
   */
  async reverseForOrder(
    input: CommissionOrderRef,
    refundRatio: number,
    session: ClientSession,
  ): Promise<void> {
    const ratio = Math.min(Math.max(refundRatio, 0), 1);
    if (ratio === 0) {
      return;
    }

    const rows = await this.ledgerModel
      .find({
        orderId: input.orderId,
        type: { $in: [CommissionLedgerType.ACCRUAL, CommissionLedgerType.SETTLEMENT] },
      })
      .session(session);

    if (rows.length === 0) {
      return;
    }

    const accrued = rows
      .filter(row => row.type === CommissionLedgerType.ACCRUAL)
      .reduce((sum, row) => sum + row.amount, 0);
    const settled = rows
      .filter(row => row.type === CommissionLedgerType.SETTLEMENT)
      .reduce((sum, row) => sum + row.amount, 0);

    /*
     * Accrual leaves the balance, settlement returns to it. On a full refund of
     * an order that settled, the two partly cancel - which is correct: the
     * merchant keeps neither the commission nor the debt from a sale that was
     * undone.
     */
    const delta = this.round((settled - accrued) * ratio);

    const establishment = await this.establishmentModel
      .findById(input.establishmentId)
      .select('commissionDue commissionCollecting')
      .session(session);

    if (!establishment) {
      // No merchant balance to adjust - but TFTW's own revenue for the sale
      // still has to come off. Returning before this left COMMISSION_EARNED /
      // SETTLED booked for a refunded order.
      this.logger.warn('Refund reversal: establishment not found; platform revenue reversed only', {
        orderId: input.orderId.toString(),
        establishmentId: input.establishmentId.toString(),
      });
      await this.reversePlatformRevenue(input.orderId, ratio, session);
      return;
    }

    /*
     * Deliberately NOT clamped at zero.
     *
     * A negative balance is a credit the merchant holds, and it is the only
     * correct outcome when a refunded order's commission was already collected
     * by an earlier settlement. Clamping discarded that credit and left the
     * merchant permanently overcharged for a sale that no longer exists -
     * silently, because the running balance still looked plausible at 0.
     *
     * The credit is consumed by the next accruals: `calculateCommissionSettlement`
     * adds to a negative balance, which stays under SETTLEMENT_THRESHOLD, so the
     * merchant is simply paid in full until the credit is used up.
     *
     * Found by the seeded chaos scenarios in `commission-scenarios.spec.ts`,
     * which assert `accrued - settled === balance` after every single event.
     */
    const balanceAfter = this.round((establishment.commissionDue ?? 0) + delta);
    /*
     * Debt a refund gives back waits outside the round; a balance that shrinks
     * below the round shrinks the round with it (never collect more than owed).
     */
    const collectingAfter = clampCollecting(establishment.commissionCollecting ?? 0, balanceAfter);

    await this.establishmentModel.updateOne(
      { _id: input.establishmentId },
      { $set: { commissionDue: balanceAfter, commissionCollecting: collectingAfter } },
      { session },
    );

    await this.reversePlatformRevenue(input.orderId, ratio, session);

    await this.ledgerModel.create(
      [
        {
          establishmentId: input.establishmentId,
          merchantId: input.merchantId,
          orderId: input.orderId,
          type: CommissionLedgerType.REVERSAL,
          amount: Math.abs(delta),
          // Signed, unlike : a reversal moves the balance either way.
          balanceDelta: delta,
          balanceAfter,
          orderSubtotal: input.subtotal,
          reason: ratio === 1 ? 'Order refunded' : `Order partially refunded (${ratio})`,
        },
      ],
      { session },
    );
  }

  /**
   * TFTW's side of the same decision, in the same transaction: what the sale
   * earned and what it collected. Revenue is recognised when it is earned - at
   * the commission moment, for every payment method: pickup confirmation, or
   * for a delivery the driver collecting the food from the merchant (see
   * .claude/work/commission-settlement-model.md) - not at online payment time,
   * which is what the platform ledger used to do (online only, a flat 19%).
   *
   * - COMMISSION_EARNED = `outcome.accrued`: 19% of every sale.
   * - COMMISSION_SETTLED = `outcome.settled`: commission collected back. Cash
   *   received, not revenue, so it is its own type and never summed as income.
   *
   * The charity pledge is not booked here: DonationsService writes it with the
   * pool contribution, so the pool and the ledger cannot disagree.
   *
   * An order paid online before this change was booked at payment time
   * (NET_COMMISSION). Booking it again at completion would count its revenue
   * twice, so such an order is skipped.
   */
  private async bookPlatformRevenue(
    input: ApplyCommissionInput,
    outcome: CommissionOutcome,
    session: ClientSession,
  ): Promise<void> {
    const bookedAtPayment = await this.platformTxModel
      .exists({ orderId: input.orderId, type: 'NET_COMMISSION', amount: { $gt: 0 } })
      .session(session);
    if (bookedAtPayment) {
      return;
    }

    const id = input.orderId.toString();
    const rows: Partial<PlatformTransaction>[] = [];
    if (outcome.accrued > 0) {
      rows.push({
        orderId: input.orderId,
        type: 'COMMISSION_EARNED',
        amount: this.round(outcome.accrued),
        currency: 'TND',
        reference: `COMMISSION-EARNED-${id}`,
        notes: `${outcome.model} ${outcome.kind} on subtotal ${input.subtotal}`,
      });
    }
    if (outcome.settled > 0) {
      rows.push({
        orderId: input.orderId,
        type: 'COMMISSION_SETTLED',
        amount: this.round(outcome.settled),
        currency: 'TND',
        reference: `COMMISSION-SETTLED-${id}`,
        notes: 'Commission collected by a settlement sale',
      });
    }
    if (rows.length > 0) {
      await this.platformTxModel.create(rows, { session, ordered: true });
    }
  }

  /**
   * Negates exactly what `bookPlatformRevenue` wrote, scaled by the refund
   * ratio. Nothing booked, nothing reversed - never a recomputed 19%.
   */
  private async reversePlatformRevenue(
    orderId: Types.ObjectId,
    ratio: number,
    session: ClientSession,
  ): Promise<void> {
    const booked = await this.platformTxModel
      .find({
        orderId,
        type: { $in: ['COMMISSION_EARNED', 'COMMISSION_SETTLED'] },
        amount: { $gt: 0 },
      })
      .session(session)
      .lean();
    if (booked.length === 0) {
      return;
    }

    await this.platformTxModel.create(
      booked.map(row => ({
        orderId,
        type: row.type,
        amount: -this.round(row.amount * ratio),
        currency: row.currency,
        reference: `REVERSAL-${row.reference}`,
        notes: ratio === 1 ? 'Order refunded' : `Order partially refunded (${ratio})`,
      })),
      { session, ordered: true },
    );
  }

  /**
   * Either row type marks the order as applied (a SETTLEMENT of a subtotal too
   * small to carry commission writes no ACCRUAL).
   */
  private async alreadyApplied(orderId: Types.ObjectId, session: ClientSession): Promise<boolean> {
    const existing = await this.ledgerModel
      .exists({
        orderId,
        type: { $in: [CommissionLedgerType.ACCRUAL, CommissionLedgerType.SETTLEMENT] },
      })
      .session(session);

    return existing !== null;
  }

  private async writeLedgerRows(
    input: ApplyCommissionInput,
    outcome: CommissionOutcome,
    session: ClientSession,
  ): Promise<void> {
    const base = {
      establishmentId: input.establishmentId,
      merchantId: input.merchantId,
      orderId: input.orderId,
      orderSubtotal: input.subtotal,
      merchantAmount: outcome.merchantAmount,
    };

    const rows: Record<string, unknown>[] = [];

    const accrual = (balanceAfter: number): Record<string, unknown> => ({
      ...base,
      type: CommissionLedgerType.ACCRUAL,
      amount: outcome.accrued,
      balanceDelta: outcome.accrued,
      balanceAfter,
    });
    const settlement = (balanceAfter: number): Record<string, unknown> => ({
      ...base,
      type: CommissionLedgerType.SETTLEMENT,
      amount: outcome.settled,
      balanceDelta: -outcome.settled,
      balanceAfter,
    });
    /*
     * In the order things happened, so each row's balanceAfter reads true:
     * LEGACY accrued first and settled from the new balance; V2 settles the
     * round first, then this order's 19% waits outside it. A NORMAL sale
     * writes its accrual only - written even at 0, so the order reads as
     * applied.
     */
    if (outcome.settled <= 0) {
      rows.push(accrual(outcome.dueAfter));
    } else if (outcome.model === 'LEGACY') {
      rows.push(accrual(this.round(outcome.dueBefore + outcome.accrued)));
      rows.push(settlement(outcome.dueAfter));
    } else {
      rows.push(settlement(this.round(outcome.dueBefore - outcome.settled)));
      if (outcome.accrued > 0) {
        rows.push(accrual(outcome.dueAfter));
      }
    }

    await this.ledgerModel.create(rows, { session, ordered: true });
  }
}
