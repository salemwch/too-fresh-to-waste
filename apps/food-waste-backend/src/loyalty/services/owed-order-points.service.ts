import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { CacheService } from '../../common/services/cache.service';
import { Order, OrderDocument, OrderStatus } from '../../orders/schemas/order.schema';
import { buildOrderCompletedEvent } from '../../orders/utils/order-completed-event.util';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { OrderEventsListener } from '../listeners/order-events.listener';
import { LoyaltyAccount, LoyaltyAccountDocument } from '../schemas/loyalty-account.schema';
import { orderCompletionRowExpr } from '../utils/order-points-row.util';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * An order younger than this is left to its own `order.completed`, which may
 * still be running.
 */
export const OWED_ORDER_MIN_AGE_MS = 15 * MINUTE_MS;

/**
 * How far back the sweep looks: two days, so an hourly sweep that misses
 * ticks (a sleeping instance, Redis down so the lock fails closed) still
 * reaches an order before it leaves the window.
 *
 * Each run goes on from where the previous one stopped and reads at most
 * MAX_PAGES x PAGE_SIZE (1,000) orders of a kind, so the orders already read
 * ahead of an owed one do not stop it being reached. Once a run reaches the
 * window's end, the next starts again at its start: a pass over N orders of a
 * kind takes ceil(N / 1,000) runs. Up to 1,000 orders of a kind in 48 hours
 * (about 21 an hour) every run reads the whole window, so an order is checked
 * about 47 times; above that, fewer times, and every order is still reached
 * while a kind completes fewer than about 1,000 orders an hour.
 */
export const OWED_ORDER_LOOKBACK_MS = 48 * HOUR_MS;

/**
 * Where the next run goes on, per completion time (an ISO date). Kept for the
 * look-back window: a place older than the window is the window start anyway.
 * Lost (Redis flushed), the next run starts at the window start.
 */
export const OWED_ORDER_SWEEP_CURSOR_KEY = 'loyalty:owed-order-sweep:cursor';
const CURSOR_TTL_SECONDS = OWED_ORDER_LOOKBACK_MS / 1000;

/** Orders read per page, and pages per kind per run: at most 2 x 5 x 200 orders a run. */
const PAGE_SIZE = 200;
const MAX_PAGES = 5;

/** The accounts whose orders are never paid: closed, or anonymised. */
const CLOSED_ACCOUNT_STATUSES = [UserStatus.DELETED, UserStatus.ANONYMIZED];

/**
 * The completed orders that earn points, by where their completion time is:
 * a pickup (PICKED_UP, or COMPLETED for a Konnect pickup) at `pickedUpAt`,
 * a delivery at `deliveredAt`. Both set by the flow that emits
 * `order.completed` (`OrderService.confirmPickup`, `DriverCashService.onDelivered`).
 */
const COMPLETED_KINDS = [
  { field: 'pickedUpAt', statuses: [OrderStatus.PICKED_UP, OrderStatus.COMPLETED] },
  { field: 'deliveredAt', statuses: [OrderStatus.DELIVERED] },
] as const;

type CompletionField = (typeof COMPLETED_KINDS)[number]['field'];

/** What `buildOrderCompletedEvent` reads, plus the completion time. */
interface CompletedOrderLean {
  _id: Types.ObjectId;
  customerId: Types.ObjectId;
  merchantId: Types.ObjectId;
  establishmentId?: Types.ObjectId;
  items: Array<{ quantity: number; offerId: Types.ObjectId }>;
  pricing?: { total?: number; subtotal?: number } | null;
  deliveryMode?: string;
  paymentDetails?: { method?: string } | null;
  pickedUpAt?: Date;
  deliveredAt?: Date;
}

const ORDER_FIELDS = {
  customerId: 1,
  merchantId: 1,
  establishmentId: 1,
  'items.quantity': 1,
  'items.offerId': 1,
  pricing: 1,
  deliveryMode: 1,
  'paymentDetails.method': 1,
  pickedUpAt: 1,
  deliveredAt: 1,
} as const;

type SweepCursor = Partial<Record<CompletionField, string>>;

/**
 * Where a kind's run starts: the stored place when it is a date inside the
 * window, else the window start (none stored, unreadable, older than the
 * window, or past its end because the run before reached it).
 */
function startOf(stored: unknown, from: Date, until: Date): Date {
  const at = typeof stored === 'string' ? new Date(stored) : null;
  return at !== null && at.getTime() > from.getTime() && at.getTime() < until.getTime() ? at : from;
}

/**
 * Pays the points of completed orders whose `order.completed` never paid
 * them. The event runs in process, once: when paying the order's points
 * fails, nothing writes the order's points row, so neither a redelivery nor
 * the row-based retry (`OrderEventsListener.retryDueOrderCompletions`) can
 * see it. The order is the record: a completed order with no points row of
 * its own is owed, and is paid through the event's own path
 * (`OrderEventsListener.completeOrder`), whose credit refuses a second row
 * for the same order, so it pays exactly once.
 *
 * An order of a closed or anonymised account is not paid: the event path
 * would open a loyalty account for that user to pay it.
 */
@Injectable()
export class OwedOrderPointsService {
  private readonly logger = new Logger(OwedOrderPointsService.name);

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    private readonly orderEvents: OrderEventsListener,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly cache: CacheService,
  ) {}

  /**
   * Orders completed between `OWED_ORDER_LOOKBACK_MS` and
   * `OWED_ORDER_MIN_AGE_MS` before `now`, read in pages through the
   * `{ status, <completion time> }` indexes, oldest first, from where the
   * previous run stopped (`OWED_ORDER_SWEEP_CURSOR_KEY`).
   *
   * @returns how many owed orders it paid.
   */
  async payOwedOrders(now: Date = new Date(), pageSize: number = PAGE_SIZE): Promise<number> {
    const from = new Date(now.getTime() - OWED_ORDER_LOOKBACK_MS);
    const until = new Date(now.getTime() - OWED_ORDER_MIN_AGE_MS);
    const stored = await this.cache.get<SweepCursor>(OWED_ORDER_SWEEP_CURSOR_KEY);
    const next: SweepCursor = {};
    let paid = 0;
    for (const kind of COMPLETED_KINDS) {
      const start = startOf(stored?.[kind.field], from, until);
      const run = await this.payKind(kind.field, kind.statuses, start, until, pageSize);
      paid += run.paid;
      if (run.resumeAfter !== null) {
        next[kind.field] = run.resumeAfter.toISOString();
      }
    }
    await this.cache.set(OWED_ORDER_SWEEP_CURSOR_KEY, next, CURSOR_TTL_SECONDS);
    return paid;
  }

  /**
   * One kind, from `after` up to `until`, at most `MAX_PAGES` pages.
   *
   * @returns what it paid, and where the next run goes on: null once it
   *          reached `until`, so the next run starts again at the window start.
   */
  private async payKind(
    field: CompletionField,
    statuses: readonly OrderStatus[],
    start: Date,
    until: Date,
    pageSize: number,
  ): Promise<{ paid: number; resumeAfter: Date | null }> {
    let paid = 0;
    let after = start;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const batch = await this.orderModel
        .find({ status: { $in: statuses }, [field]: { $gt: after, $lte: until } })
        .sort({ [field]: 1 })
        .limit(pageSize)
        .select(ORDER_FIELDS)
        .lean<CompletedOrderLean[]>();
      const first = batch[0]?.[field];
      const last = batch[batch.length - 1]?.[field];
      if (first === undefined || last === undefined) {
        return { paid, resumeAfter: null };
      }

      const customerIds = [...new Set(batch.map(order => order.customerId.toHexString()))].map(
        id => new Types.ObjectId(id),
      );
      const payable = await this.openCustomers(customerIds);
      const settled = await this.paidOrderIds(batch, customerIds);
      for (const order of batch) {
        const completedAt = order[field];
        if (
          settled.has(order._id.toHexString()) ||
          !payable.has(order.customerId.toHexString()) ||
          completedAt === undefined
        ) {
          continue;
        }
        try {
          await this.orderEvents.completeOrder(buildOrderCompletedEvent(order, completedAt));
          paid += 1;
        } catch (error) {
          // The next pass tries it again; it does not hold up the others.
          this.logger.error(
            `Owed points of order ${order._id.toHexString()} not paid: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      if (batch.length < pageSize) {
        return { paid, resumeAfter: null };
      }
      // Orders sharing the page's last millisecond may go on past the page:
      // the next page starts just before it and reads them (the ones already
      // read are paid now, or retried once more). A page that is all one
      // millisecond moves past it, so a run always moves on; the orders of
      // that millisecond beyond the page wait for the next pass.
      after = first.getTime() === last.getTime() ? last : new Date(last.getTime() - 1);
    }
    this.logger.warn(
      `Owed order sweep stopped after ${MAX_PAGES} pages of ${field}; the next run goes on from there`,
    );
    return { paid, resumeAfter: after };
  }

  /** The customers whose account is not closed or anonymised (a missing user is neither). */
  private async openCustomers(customerIds: readonly Types.ObjectId[]): Promise<Set<string>> {
    const open = await this.userModel
      .find({ _id: { $in: customerIds }, status: { $nin: CLOSED_ACCOUNT_STATUSES } })
      .select({ _id: 1 })
      .lean<Array<{ _id: Types.ObjectId }>>();
    return new Set(open.map(user => user._id.toHexString()));
  }

  /** The orders of `batch` whose own points row exists, read by customer (`userId` is unique). */
  private async paidOrderIds(
    batch: readonly CompletedOrderLean[],
    customerIds: readonly Types.ObjectId[],
  ): Promise<Set<string>> {
    const orderIds = batch.map(order => order._id);
    const rows = await this.loyaltyModel.aggregate<{ paid: Types.ObjectId[] }>([
      { $match: { userId: { $in: customerIds } } },
      {
        $project: {
          _id: 0,
          paid: {
            $map: {
              input: {
                $filter: {
                  input: { $ifNull: ['$pointsHistory', []] },
                  as: 'row',
                  cond: {
                    $and: [{ $in: ['$$row.orderId', orderIds] }, orderCompletionRowExpr('$$row')],
                  },
                },
              },
              in: '$$this.orderId',
            },
          },
        },
      },
    ]);
    return new Set(rows.flatMap(row => row.paid.map(id => id.toHexString())));
  }
}
