import { ORDER_GRACE_PERIOD_MS } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';

import { NotificationService } from '../../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../../notifications/types/notification.types';
import { Order, OrderDocument, OrderStatus } from '../schemas/order.schema';

/** The reminder goes out this long before the pickup window ends. */
export const PICKUP_REMINDER_LEAD_MS = 2 * 60 * 60 * 1000;

/**
 * How late a reminder may still go out after its time. Past this, "Pickup in
 * 2 hours!" is no longer true. It also bounds the deploy of this change:
 * orders from before it have no `pickupReminderSentAt`, so a reminder the old
 * code sent less than this long before the deploy can go out once more. Older
 * ones cannot.
 */
export const PICKUP_REMINDER_LATE_LIMIT_MS = 30 * 60 * 1000;

/**
 * When an order's reminder is due, or null when it gets none: only pickup
 * orders with a valid end to their window are reminded. Shared by the scheduler
 * (order creation) and the tests, so the rule has one definition.
 */
export function pickupReminderAt(order: {
  deliveryMode?: string;
  expiresAt?: Date | null;
}): Date | null {
  // An unparseable date would schedule a job with a NaN delay.
  if (
    order.deliveryMode !== 'pickup' ||
    !order.expiresAt ||
    Number.isNaN(order.expiresAt.getTime())
  ) {
    return null;
  }
  return new Date(order.expiresAt.getTime() - ORDER_GRACE_PERIOD_MS - PICKUP_REMINDER_LEAD_MS);
}

/** Pickup orders the customer still has to collect. */
export const REMINDER_ELIGIBLE_STATUSES = [
  OrderStatus.PENDING,
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
  OrderStatus.READY_FOR_PICKUP,
];

/** Bounded per sweep; the next sweep takes the rest. */
const SWEEP_BATCH = 200;

interface ClaimedOrder {
  _id: Types.ObjectId;
  customerId: Types.ObjectId;
  establishmentId?: { name?: string } | Types.ObjectId | null;
  items?: { offerTitle?: string }[];
  expiresAt: Date;
}

/**
 * The 2-hour pickup reminder, sent at most once per order.
 *
 * Two paths reach it: the delayed queue job scheduled at order creation (the
 * punctual path) and a sweep every few minutes (the durable path, for when
 * Redis lost the job). Both go through sendIfDue, whose atomic claim on
 * `pickupReminderSentAt` lets exactly one of them send.
 *
 * Due means: a pickup order the customer has not collected, whose 2-hour mark
 * passed at most PICKUP_REMINDER_LATE_LIMIT_MS ago. The window closes at
 * `expiresAt - ORDER_GRACE_PERIOD_MS` (expiresAt carries the grace period).
 */
@Injectable()
export class PickupReminderService {
  private readonly logger = new Logger(PickupReminderService.name);

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly notificationService: NotificationService,
  ) {}

  /**
   * Orders whose reminder is due at `now` and not yet sent: the reminder time
   * (expiresAt - grace - 2h) has passed by at most
   * PICKUP_REMINDER_LATE_LIMIT_MS, and the order existed at that time (one
   * created inside its last 2 hours was never reminded, and still is not).
   */
  private dueFilter(now: Date): FilterQuery<OrderDocument> {
    const offset = ORDER_GRACE_PERIOD_MS + PICKUP_REMINDER_LEAD_MS;
    return {
      deliveryMode: 'pickup',
      status: { $in: REMINDER_ELIGIBLE_STATUSES },
      pickupReminderSentAt: { $exists: false },
      expiresAt: {
        $gt: new Date(now.getTime() + offset - PICKUP_REMINDER_LATE_LIMIT_MS),
        $lte: new Date(now.getTime() + offset),
      },
      $expr: { $lte: ['$createdAt', { $subtract: ['$expiresAt', offset] }] },
    };
  }

  /**
   * Sends the reminder if it is due and nobody has sent it.
   *
   * @returns true when this call claimed and sent it, false when it was not
   *          due, already sent, or the order moved on.
   */
  async sendIfDue(orderId: string, now: Date = new Date()): Promise<boolean> {
    if (!Types.ObjectId.isValid(orderId)) {
      return false;
    }

    // The claim. A sent-but-failed reminder keeps its claim: see
    // .claude/work/durable-deadlines.md, Decision 2.
    const order = await this.orderModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(orderId), ...this.dueFilter(now) },
        { $set: { pickupReminderSentAt: now } },
        { new: true },
      )
      .select('customerId establishmentId items expiresAt')
      .populate({ path: 'establishmentId', select: 'name' })
      .lean<ClaimedOrder>()
      .exec();

    if (!order) {
      return false;
    }

    const establishment =
      order.establishmentId && !(order.establishmentId instanceof Types.ObjectId)
        ? order.establishmentId
        : null;
    const establishmentName = establishment?.name ?? 'the establishment';
    const offerTitle = order.items?.[0]?.offerTitle ?? 'your order';

    const result = await this.notificationService.sendNotification({
      type: NotificationType.PUSH,
      trigger: NotificationTrigger.PICKUP_REMINDER_2H,
      target: { userId: order.customerId.toString() },
      payload: {
        title: 'Pickup in 2 hours!',
        body: `Your order "${offerTitle}" from ${establishmentName} expires in 2 hours. Don't miss it!`,
        data: {
          trigger: 'pickup_reminder_2h',
          orderId,
        },
      },
      priority: NotificationPriority.HIGH,
    });

    if (!result.success) {
      this.logger.warn(
        `Pickup reminder for order ${orderId} not delivered: ${result.error ?? 'unknown'}`,
      );
    }
    return true;
  }

  /**
   * Sends every reminder that is due and unsent: the catch-up for jobs a
   * Redis loss removed.
   *
   * @returns how many reminders this run sent
   */
  async sendDueReminders(now: Date = new Date()): Promise<number> {
    const due = await this.orderModel
      .find(this.dueFilter(now))
      .select('_id')
      // Closest to its window's end first, if a run ever has more than a batch.
      .sort({ expiresAt: 1 })
      .limit(SWEEP_BATCH)
      .lean<{ _id: Types.ObjectId }[]>()
      .exec();

    let sent = 0;
    for (const { _id } of due) {
      try {
        if (await this.sendIfDue(_id.toString(), now)) {
          sent += 1;
        }
      } catch (error) {
        // One failure must not stop the rest of the batch.
        this.logger.error(`Pickup reminder sweep failed for order ${_id.toString()}:`, error);
      }
    }
    return sent;
  }
}
