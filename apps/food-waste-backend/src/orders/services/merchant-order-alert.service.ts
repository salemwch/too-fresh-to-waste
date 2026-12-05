import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { ORDER_PREPARABLE_EVENT, OrderPreparableEvent } from '../../common/events/order.events';
import type { AppLocale } from '../../common/i18n/request-locale';
import { configuredWebsiteLink } from '../../common/utils/website-link';
import {
  Establishment,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  merchantNewOrderCopy,
  noticeLocale,
  type MerchantNewOrderCopyFacts,
} from '../../notifications/i18n/notification-copy';
import { NotificationService } from '../../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../../notifications/types/notification.types';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import { newOrderStaffFilter } from '../../users/utils/shop-staff.util';
import { WebSocketService } from '../../websocket/websocket.service';
import { isShopAlertStatus } from '../constants/shop-alert-order-statuses.constant';
import { Order, type OrderDocument } from '../schemas/order.schema';

/** What the alert reads of the order. */
interface AlertedOrder {
  _id: Types.ObjectId;
  orderNumber: string;
  status: string;
  establishmentId: Types.ObjectId;
  customerId?: Types.ObjectId | null;
  deliveryMode?: 'pickup' | 'delivery';
  items?: Array<{ offerTitle?: string; quantity?: number; unitPrice?: number }>;
  pickupDetails?: {
    timeSlot?: { startTime?: string; endTime?: string };
    scheduledDate?: Date;
    pickupCode?: string;
  };
  pricing?: { subtotal?: number };
}

const ALERTED_ORDER_FIELDS =
  'orderNumber status establishmentId customerId deliveryMode items.offerTitle items.quantity items.unitPrice pickupDetails.timeSlot pickupDetails.scheduledDate pickupDetails.pickupCode pricing.subtotal';

interface Recipient {
  _id: Types.ObjectId;
  preferences?: { language?: string };
}

/**
 * A new order the shop can prepare (`ORDER_PREPARABLE_EVENT`): the live
 * update of the dashboard and an urgent push, to the shop's owner (unless
 * their account is closed) and every active location manager
 * (`newOrderStaffFilter`), each in their own language, opening the order on
 * the merchant dashboard. When it is sent, and that it is sent once per order,
 * is the emitters' part (see the event).
 *
 * The push never names the pickup code: it shows on a lock screen. The
 * dashboard's live update carries it, as before. The push is queued (Bull
 * retries a provider's bad minute); one tag per order (`order-<id>`: the
 * browser's notification tag, Android's `notification.tag`, the APNs collapse
 * id), so a retry replaces the notification on every device rather than
 * adding one.
 */
@Injectable()
export class MerchantOrderAlertService {
  private readonly logger = new Logger(MerchantOrderAlertService.name);

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @Inject(forwardRef(() => NotificationService))
    private readonly notificationService: NotificationService,
    @Inject(forwardRef(() => WebSocketService))
    private readonly webSocketService: WebSocketService,
    private readonly configService: ConfigService,
  ) {}

  /** Never rejects: an alert that fails is logged, and the order stands. */
  @OnEvent(ORDER_PREPARABLE_EVENT)
  async onOrderPreparable(event: OrderPreparableEvent): Promise<void> {
    try {
      await this.alert(event.orderId);
    } catch (error) {
      this.logger.error(
        `New-order alert for order ${event.orderId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async alert(orderId: string): Promise<void> {
    const order = await this.orderModel
      .findById(orderId)
      .select(ALERTED_ORDER_FIELDS)
      .lean<AlertedOrder>()
      .exec();
    if (!order) {
      this.logger.warn(`New-order alert for order ${orderId} not sent: order not found`);
      return;
    }
    // The event was emitted while the order could be prepared; it may have
    // been cancelled or expired since, or moved on (a driver took a cash
    // delivery order, which the shop still has to hand over: still told). This
    // read can only drop an alert, never add one: it runs once per event, and
    // the event is emitted once per order (see `OrderPreparableEvent`), so an
    // order whose status changes again later is never read here a second time.
    if (!isShopAlertStatus(order.status)) {
      this.logger.log(
        `New-order alert for order ${order.orderNumber} not sent: it is ${order.status} now`,
      );
      return;
    }
    const shop = await this.establishmentModel
      .findById(order.establishmentId)
      .select('ownerId')
      .lean<{ _id: Types.ObjectId; ownerId?: Types.ObjectId | null }>()
      .exec();
    const recipients = shop
      ? await this.userModel
          .find(newOrderStaffFilter({ _id: shop._id, ownerId: shop.ownerId ?? null }))
          .select('preferences.language')
          .lean<Recipient[]>()
          .exec()
      : [];
    if (!shop || recipients.length === 0) {
      this.logger.warn(
        `New-order alert for order ${order.orderNumber} not sent: nobody to tell (owner's account closed or missing, no active location manager)`,
      );
      return;
    }

    const live = await this.dashboardUpdateOf(order);
    for (const recipient of recipients) {
      this.webSocketService.sendToUser(recipient._id.toHexString(), 'order:new', live);
    }

    const facts = copyFactsOf(order);
    for (const recipient of recipients) {
      await this.queuePush(order, shop._id, facts, recipient);
    }
  }

  /** The dashboard's live order: as before, the pickup code included, food price only. */
  private async dashboardUpdateOf(order: AlertedOrder): Promise<Record<string, unknown>> {
    const customer = order.customerId
      ? await this.userModel
          .findById(order.customerId)
          .select('firstName lastName')
          .lean<{ firstName?: string; lastName?: string }>()
          .exec()
      : null;
    // Either name alone is still a name; a last name is optional at sign-up.
    const customerName =
      [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') || 'Customer';
    return {
      orderId: order._id.toHexString(),
      orderNumber: order.orderNumber,
      status: order.status,
      items: (order.items ?? []).map(item => ({
        title: item.offerTitle,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      })),
      pickupDetails: {
        timeSlot: order.pickupDetails?.timeSlot,
        scheduledDate: order.pickupDetails?.scheduledDate,
        pickupCode: order.pickupDetails?.pickupCode,
      },
      customerName,
      // Food price only - a merchant never sees delivery money (see
      // orders/utils/merchant-order-view.ts). `pricing.total` includes the
      // delivery fee and must never reach this payload.
      pricing: { subtotal: order.pricing?.subtotal },
    };
  }

  private async queuePush(
    order: AlertedOrder,
    shopId: Types.ObjectId,
    facts: MerchantNewOrderCopyFacts,
    recipient: Recipient,
  ): Promise<void> {
    const locale = noticeLocale(recipient.preferences?.language);
    const words = merchantNewOrderCopy(locale, facts);
    const orderId = order._id.toHexString();
    const clickAction = this.orderLink(locale, orderId);
    const trigger = NotificationTrigger.MERCHANT_NEW_ORDER;
    // queueNotification never rejects: a queue it cannot reach is logged there.
    await this.notificationService.queueNotification({
      type: NotificationType.PUSH,
      trigger,
      target: { userId: recipient._id.toHexString(), establishmentId: shopId.toHexString() },
      payload: {
        title: words.title,
        body: words.body,
        ...(clickAction !== undefined && { clickAction }),
        tag: `order-${orderId}`,
        urgent: true,
        data: { trigger, orderId, establishmentId: shopId.toHexString() },
      },
      priority: NotificationPriority.HIGH,
    });
  }

  /**
   * The order on the merchant dashboard in the reader's language, as an
   * absolute URL (a web push link must be one); none when the website's
   * address is not configured.
   */
  private orderLink(locale: AppLocale, orderId: string): string | undefined {
    return configuredWebsiteLink(this.configService, locale, `/merchant/orders/${orderId}`);
  }
}

function copyFactsOf(order: AlertedOrder): MerchantNewOrderCopyFacts {
  const slot = order.pickupDetails?.timeSlot;
  return {
    orderNumber: order.orderNumber,
    itemCount: (order.items ?? []).reduce((sum, item) => sum + (item.quantity ?? 0), 0),
    deliveryMode: order.deliveryMode === 'delivery' ? 'delivery' : 'pickup',
    pickupWindow:
      slot?.startTime && slot.endTime ? { start: slot.startTime, end: slot.endTime } : undefined,
  };
}
