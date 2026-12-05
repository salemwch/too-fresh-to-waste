import { OrderStatus } from '@foodwaste/shared';

import {
  isPreparableStatus,
  PREPARABLE_ORDER_STATUSES,
} from './preparable-order-statuses.constant';

/**
 * Asserted across the whole enum, so a status added later is decided here
 * rather than silently announced (or silently dropped) by the new-order alerts.
 */
describe('PREPARABLE_ORDER_STATUSES', () => {
  const PREPARABLE = [OrderStatus.RESERVED, OrderStatus.CONFIRMED];

  it('is exactly the statuses an order enters when the shop can prepare it', () => {
    expect([...PREPARABLE_ORDER_STATUSES].sort()).toEqual([...PREPARABLE].sort());
  });

  it.each(Object.values(OrderStatus))('%s is preparable only if listed', status => {
    expect(isPreparableStatus(status)).toBe(PREPARABLE.includes(status));
  });

  it.each([undefined, '', 'unknown'])('a missing or unknown status (%p) is not', status => {
    expect(isPreparableStatus(status)).toBe(false);
  });
});
