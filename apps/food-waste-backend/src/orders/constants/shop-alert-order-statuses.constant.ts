import { OrderStatus } from '@foodwaste/shared';

import { OPEN_ORDER_STATUSES } from './open-order-statuses.constant';

/**
 * The statuses in which a shop is still told of a new order
 * (`ORDER_PREPARABLE_EVENT`, `MerchantOrderAlertService`): every open order
 * except one still waiting for its online payment, which is announced again
 * once paid. Wider than `PREPARABLE_ORDER_STATUSES` on purpose: a cash
 * delivery order a driver takes (CONFIRMED to DRIVER_ASSIGNED) before the
 * alert reads it is still an order the shop has to hand over, so it is told;
 * the drivers' push keeps the narrow set, since a taken order is offered to no
 * other driver. Derived from `OPEN_ORDER_STATUSES`, so a status added later is
 * told until someone decides otherwise; its spec pins the members.
 */
export const SHOP_ALERT_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze(
  OPEN_ORDER_STATUSES.filter(status => status !== OrderStatus.PENDING_PAYMENT),
);

/** Whether an order read now is still one its shop is told of. */
export function isShopAlertStatus(status: string | undefined): boolean {
  return SHOP_ALERT_ORDER_STATUSES.some(told => told === status);
}
