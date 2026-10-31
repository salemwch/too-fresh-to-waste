import { ORDER_CREATED_EVENT, OrderCreatedEvent } from '../../common/events/order.events';

import { idOf } from './order-completed-event.util';

/** The fields of an order the creation event reads. Populated or not. */
interface CreatedOrder {
  _id: unknown;
  customerId: unknown;
  orderNumber?: string;
  items: ReadonlyArray<{ offerId: unknown }>;
  createdAt?: Date | undefined;
}

/** The event for an order: its customer, each of its offers once, when it was placed. */
function orderCreatedEventOf(order: CreatedOrder): OrderCreatedEvent {
  const offerIds = order.items
    .map(item => idOf(item.offerId))
    .filter((id): id is string => id !== undefined);
  return new OrderCreatedEvent(
    idOf(order._id) ?? '',
    idOf(order.customerId) ?? '',
    [...new Set(offerIds)],
    order.createdAt ?? new Date(),
  );
}

/**
 * `order.created`, after the commit of the transaction that created the
 * order (`OrderCreatedEvent`). A failure is logged, never thrown: the order
 * stands, and a lost event costs the push outcomes one statistic.
 */
export async function announceOrderCreated(
  bus: { emit(name: string, payload: object): Promise<void> },
  onError: (message: string) => void,
  order: CreatedOrder,
): Promise<void> {
  try {
    await bus.emit(ORDER_CREATED_EVENT, orderCreatedEventOf(order));
  } catch (error) {
    onError(
      `${ORDER_CREATED_EVENT} not announced for order ${order.orderNumber ?? idOf(order._id) ?? '?'}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
