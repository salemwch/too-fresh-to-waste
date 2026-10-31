import { ORDER_PURCHASED_EVENT, OrderPurchasedEvent } from '../../common/events/order.events';

import { idOf } from './order-completed-event.util';

/** The fields of an order the purchase event reads. Populated or not. */
interface PurchasedOrder {
  _id: unknown;
  customerId: unknown;
  orderNumber?: string;
  items: ReadonlyArray<{ offerId: unknown }>;
  createdAt?: Date | undefined;
}

/** The event for an order: its customer, each of its offers once, when it was placed. */
function orderPurchasedEventOf(order: PurchasedOrder): OrderPurchasedEvent {
  const offerIds = order.items
    .map(item => idOf(item.offerId))
    .filter((id): id is string => id !== undefined);
  return new OrderPurchasedEvent(
    idOf(order._id) ?? '',
    idOf(order.customerId) ?? '',
    [...new Set(offerIds)],
    order.createdAt ?? new Date(),
  );
}

/**
 * `order.purchased`, after the commit of the write that made the order a
 * purchase (`OrderPurchasedEvent`). A failure is logged, never thrown: the
 * order stands, and a lost event costs the push outcomes one statistic.
 */
export async function announceOrderPurchased(
  bus: { emit(name: string, payload: object): Promise<void> },
  onError: (message: string) => void,
  order: PurchasedOrder,
): Promise<void> {
  try {
    await bus.emit(ORDER_PURCHASED_EVENT, orderPurchasedEventOf(order));
  } catch (error) {
    onError(
      `${ORDER_PURCHASED_EVENT} not announced for order ${order.orderNumber ?? idOf(order._id) ?? '?'}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
