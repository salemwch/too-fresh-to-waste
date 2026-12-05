import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { ORDER_PREPARABLE_EVENT, OrderPreparableEvent } from '../../common/events/order.events';
import { isPreparableStatus } from '../../orders/constants/preparable-order-statuses.constant';
import { Order, type OrderDocument } from '../../orders/schemas/order.schema';
import {
  DriverNotificationsService,
  NEW_DELIVERY_ORDER_FIELDS,
  type NewDeliveryOrder,
} from '../services/driver-notifications.service';

/**
 * A new delivery order enters the drivers' pool when the shop can prepare it
 * (`ORDER_PREPARABLE_EVENT`): a cash order when it is placed, an online one
 * once its payment is confirmed, and once per order (the event's emitters
 * see to that). An online order still waiting for its payment never reaches a
 * driver.
 *
 * An event rather than a direct call: OrdersModule already owns the Order
 * model that DriversModule reads, so injecting DriversService into
 * OrdersService would close a module cycle.
 */
@Injectable()
export class DeliveryOrderListener {
  private readonly logger = new Logger(DeliveryOrderListener.name);

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly driverNotifications: DriverNotificationsService,
  ) {}

  /**
   * Fan the order out to nearby online drivers. Errors are swallowed inside
   * the notification service, but guard here too: an unhandled rejection in an
   * event handler would otherwise surface as an unhandled promise rejection.
   */
  @OnEvent(ORDER_PREPARABLE_EVENT, { async: true })
  async handleOrderPreparable(event: OrderPreparableEvent): Promise<void> {
    try {
      const order = await this.orderModel
        .findById(event.orderId)
        .select(`deliveryMode status ${NEW_DELIVERY_ORDER_FIELDS}`)
        .lean<NewDeliveryOrder & { deliveryMode?: string; status?: string }>()
        .exec();
      // A pickup order has no driver. The status is read again because the
      // order may have been cancelled, expired or taken by a driver since the
      // event; this read can only hold a push back, never send a second one:
      // it runs once per event, and the event is emitted once per order.
      if (order?.deliveryMode !== 'delivery' || !isPreparableStatus(order.status)) {
        return;
      }
      await this.driverNotifications.notifyNearbyDriversOfNewOrder(order);
    } catch (err) {
      this.logger.error('Failed to dispatch new delivery order to drivers', err);
    }
  }
}
