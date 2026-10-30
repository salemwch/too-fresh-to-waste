import { OrderStatus } from '@foodwaste/shared';

import { FULFILLED_STATUSES } from './fulfilled-statuses.constant';

const ENDED: readonly OrderStatus[] = [
  OrderStatus.CANCELLED,
  OrderStatus.EXPIRED,
  OrderStatus.REFUNDED,
];

/**
 * Orders still on their way to the person: placed, paid or unpaid, being
 * prepared, ready, or with a driver. Derived from the enum, so a status added
 * later counts as open until someone decides otherwise. Read by the
 * favourite-back dispatch check (a person with this bag coming is not told it
 * is back); its spec pins the members.
 */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze(
  Object.values(OrderStatus).filter(
    status => !FULFILLED_STATUSES.includes(status) && !ENDED.includes(status),
  ),
);
