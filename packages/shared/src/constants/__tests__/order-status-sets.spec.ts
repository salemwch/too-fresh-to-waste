import { OrderStatus } from '../../enums/order.enum';
import {
  ENDED_ORDER_STATUSES,
  FULFILLED_ORDER_STATUSES,
  OPEN_ORDER_STATUSES,
  PAID_ORDER_STATUSES,
  REVIEWABLE_ORDER_STATUSES,
} from '../order.constants';

/**
 * The backend's figures, its stock checks and the apps build their cases from
 * these sets, so they cannot notice one changing. This pins the members by
 * name.
 */
describe('order status sets', () => {
  it('fulfilled is exactly the statuses where the food reached a person', () => {
    expect([...FULFILLED_ORDER_STATUSES].sort()).toEqual(
      [OrderStatus.PICKED_UP, OrderStatus.DELIVERED, OrderStatus.COMPLETED].sort(),
    );
  });

  /**
   * An order can be reviewed once the food reached the customer, which is what
   * the impact figures count as rescued. Two lists would let a status counted
   * as rescued be one that cannot be reviewed, or the reverse.
   */
  it('reviewable is exactly the fulfilled set', () => {
    expect([...REVIEWABLE_ORDER_STATUSES].sort()).toEqual([...FULFILLED_ORDER_STATUSES].sort());
  });

  it('open is every status still on its way, and nothing fulfilled or ended', () => {
    expect([...OPEN_ORDER_STATUSES].sort()).toEqual(
      [
        OrderStatus.PENDING,
        OrderStatus.PENDING_PAYMENT,
        OrderStatus.RESERVED,
        OrderStatus.CONFIRMED,
        OrderStatus.READY_FOR_PICKUP,
        OrderStatus.DRIVER_ASSIGNED,
        OrderStatus.OUT_FOR_DELIVERY,
      ].sort(),
    );
  });

  it('open, fulfilled and ended split every status, each in exactly one', () => {
    const all = [...OPEN_ORDER_STATUSES, ...FULFILLED_ORDER_STATUSES, ...ENDED_ORDER_STATUSES];
    expect(all.sort()).toEqual(Object.values(OrderStatus).sort());
  });

  it('paid is open plus fulfilled', () => {
    expect([...PAID_ORDER_STATUSES].sort()).toEqual(
      [...OPEN_ORDER_STATUSES, ...FULFILLED_ORDER_STATUSES].sort(),
    );
  });

  it.each([
    ['FULFILLED_ORDER_STATUSES', FULFILLED_ORDER_STATUSES],
    ['OPEN_ORDER_STATUSES', OPEN_ORDER_STATUSES],
  ] as const)('%s cannot be changed at run time', (_name, set) => {
    expect(Object.isFrozen(set)).toBe(true);
  });
});
