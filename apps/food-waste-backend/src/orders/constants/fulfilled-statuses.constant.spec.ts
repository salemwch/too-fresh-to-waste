import { OrderStatus, REVIEWABLE_ORDER_STATUSES } from '@foodwaste/shared';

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

  /**
   * An order can be reviewed once the food reached the customer
   * (`REVIEWABLE_ORDER_STATUSES`, shared with the app), which is what this
   * constant counts as rescued. The two answer one question, so they must not
   * part: a status counted as rescued that cannot be reviewed, or the
   * reverse, would make the impact figures and the review rule disagree.
   */
  it('is the set of statuses an order can be reviewed in', () => {
    expect([...FULFILLED_STATUSES].sort()).toEqual([...REVIEWABLE_ORDER_STATUSES].sort());
  });

  it('cannot be changed at run time', () => {
    expect(Object.isFrozen(FULFILLED_STATUSES)).toBe(true);
  });
});
