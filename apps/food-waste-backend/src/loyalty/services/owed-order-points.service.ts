import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Order, OrderDocument, OrderStatus } from '../../orders/schemas/order.schema';
import { buildOrderCompletedEvent } from '../../orders/utils/order-completed-event.util';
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
 * How far back the sweep looks. Two days: an hourly sweep that misses ticks
 * (a sleeping instance, Redis down so the lock fails closed) still sees every
 * order dozens of times before it leaves the window.
 */
export const OWED_ORDER_LOOKBACK_MS = 48 * HOUR_MS;

/** Orders read per page, and pages per kind per run: at most 2 x 5 x 200 orders a run. */
const PAGE_SIZE = 200;
const MAX_PAGES = 5;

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

/**
 * Pays the points of completed orders whose `order.completed` never paid
 * them. The event runs in process, once: when paying the order's points
 * fails, nothing writes the order's points row, so neither a redelivery nor
 * the row-based retry (`OrderEventsListener.retryDueOrderCompletions`) can
 * see it. The order is the record: a completed order with no points row of
 * its own is owed, and is paid through the event's own path
 * (`OrderEventsListener.completeOrder`), whose credit refuses a second row
 * for the same order, so it pays exactly once.
 */
@Injectable()
export class OwedOrderPointsService {
  private readonly logger = new Logger(OwedOrderPointsService.name);

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    private readonly orderEvents: OrderEventsListener,
  ) {}

  /**
   * Orders completed between `OWED_ORDER_LOOKBACK_MS` and
   * `OWED_ORDER_MIN_AGE_MS` before `now`, read in pages through the
   * `{ status, <completion time> }` indexes, oldest first.
   *
   * @returns how many owed orders it paid.
   */
  async payOwedOrders(now: Date = new Date(), pageSize: number = PAGE_SIZE): Promise<number> {
    const from = new Date(now.getTime() - OWED_ORDER_LOOKBACK_MS);
    const until = new Date(now.getTime() - OWED_ORDER_MIN_AGE_MS);
    let paid = 0;
    for (const kind of COMPLETED_KINDS) {
      paid += await this.payKind(kind.field, kind.statuses, from, until, pageSize);
    }
    return paid;
  }

  private async payKind(
    field: CompletionField,
    statuses: readonly OrderStatus[],
    from: Date,
    until: Date,
    pageSize: number,
  ): Promise<number> {
    let paid = 0;
    let after = from;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const batch = await this.orderModel
        .find({ status: { $in: statuses }, [field]: { $gt: after, $lte: until } })
        .sort({ [field]: 1 })
        .limit(pageSize)
        .select(ORDER_FIELDS)
        .lean<CompletedOrderLean[]>();
      const last = batch[batch.length - 1]?.[field];
      if (last === undefined) {
        return paid;
      }

      const settled = await this.paidOrderIds(batch);
      for (const order of batch) {
        const completedAt = order[field];
        if (settled.has(order._id.toHexString()) || completedAt === undefined) {
          continue;
        }
        try {
          await this.orderEvents.completeOrder(buildOrderCompletedEvent(order, completedAt));
          paid += 1;
        } catch (error) {
          // The next run tries it again; it does not hold up the others.
          this.logger.error(
            `Owed points of order ${order._id.toHexString()} not paid: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      if (batch.length < pageSize) {
        return paid;
      }
      // Orders sharing the boundary millisecond are seen again by a later run:
      // the window moves on every hour.
      after = last;
    }
    this.logger.warn(
      `Owed order sweep stopped after ${MAX_PAGES} pages of ${field}; the next run goes on`,
    );
    return paid;
  }

  /** The orders of `batch` whose own points row exists, read by customer (`userId` is unique). */
  private async paidOrderIds(batch: readonly CompletedOrderLean[]): Promise<Set<string>> {
    const orderIds = batch.map(order => order._id);
    const customerIds = [...new Set(batch.map(order => order.customerId.toHexString()))].map(
      id => new Types.ObjectId(id),
    );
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
