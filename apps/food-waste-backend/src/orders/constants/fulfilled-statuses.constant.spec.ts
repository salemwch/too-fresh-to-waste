import { OrderStatus } from '@foodwaste/shared';

import { FULFILLED_STATUSES } from './fulfilled-statuses.constant';

/**
 * The integration specs build their "fulfilled" and "not fulfilled" cases from
 * this constant, so they cannot notice it changing. This pins its members by
 * name: food that reached a person, and nothing that is still on its way.
 */
describe('FULFILLED_STATUSES', () => {
  it('is exactly the statuses where the food reached a person', () => {
    expect([...FULFILLED_STATUSES].sort()).toEqual(
      [OrderStatus.PICKED_UP, OrderStatus.DELIVERED, OrderStatus.COMPLETED].sort(),
    );
  });

  it.each([
    OrderStatus.PENDING,
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
    OrderStatus.CANCELLED,
    OrderStatus.EXPIRED,
  ])('does not count %s, where the food has not reached anyone', status => {
    expect(FULFILLED_STATUSES).not.toContain(status);
  });

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(FULFILLED_STATUSES)).toBe(true);
  });
});
