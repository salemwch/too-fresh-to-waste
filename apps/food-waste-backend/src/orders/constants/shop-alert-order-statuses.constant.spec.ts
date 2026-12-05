import { OrderStatus } from '@foodwaste/shared';

import { PREPARABLE_ORDER_STATUSES } from './preparable-order-statuses.constant';
import { isShopAlertStatus, SHOP_ALERT_ORDER_STATUSES } from './shop-alert-order-statuses.constant';

/**
 * Every status is named here on one side or the other, so a status added
 * later fails this spec until someone decides whether its shop is told. The
 * real-MongoDB alert spec builds its cases from the constant, so it cannot
 * notice the constant changing: this pins its members by name.
 */
describe('SHOP_ALERT_ORDER_STATUSES', () => {
  /** An order the shop still has to see through: placed, being prepared, ready, or with a driver. */
  const TOLD = [
    OrderStatus.PENDING,
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
  ];
  /** Still waiting for its payment (told once paid), or closed. */
  const NOT_TOLD = [
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.PICKED_UP,
    OrderStatus.COMPLETED,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
    OrderStatus.EXPIRED,
    OrderStatus.REFUNDED,
  ];

  it('names every status of the enum once, told or not', () => {
    expect([...TOLD, ...NOT_TOLD].sort()).toEqual(Object.values(OrderStatus).sort());
  });

  it('is exactly the statuses whose shop is told', () => {
    expect([...SHOP_ALERT_ORDER_STATUSES].sort()).toEqual([...TOLD].sort());
  });

  it.each(TOLD)('an order now %s is still told: the shop has it to see through', status => {
    expect(isShopAlertStatus(status)).toBe(true);
  });

  it.each(NOT_TOLD)('an order now %s is told to nobody', status => {
    expect(isShopAlertStatus(status)).toBe(false);
  });

  it.each([undefined, '', 'unknown'])('a missing or unknown status (%p) is not told', status => {
    expect(isShopAlertStatus(status)).toBe(false);
  });

  /**
   * The drivers' push reads the narrower `PREPARABLE_ORDER_STATUSES` (an
   * order a driver took is offered to no other), so an order a driver is
   * offered is always one its shop is told of, never the reverse.
   */
  it('covers every status the nearby drivers are told of', () => {
    expect(PREPARABLE_ORDER_STATUSES.filter(status => !isShopAlertStatus(status))).toEqual([]);
    expect(isShopAlertStatus(OrderStatus.DRIVER_ASSIGNED)).toBe(true);
    expect(PREPARABLE_ORDER_STATUSES).not.toContain(OrderStatus.DRIVER_ASSIGNED);
  });

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(SHOP_ALERT_ORDER_STATUSES)).toBe(true);
  });
});
