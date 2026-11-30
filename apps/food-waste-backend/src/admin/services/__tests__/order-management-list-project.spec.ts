/**
 * The admin order list projects an inclusion `$project`, which drops every
 * unlisted field: `cancellationCode` must be listed or the list never shows
 * why the platform cancelled an order.
 */
import { LIST_PROJECT } from '../order-management.service';

describe('admin order list projection', () => {
  it('includes cancellationCode next to the free-text reason', () => {
    expect(LIST_PROJECT['cancellationCode']).toBe(1);
    expect(LIST_PROJECT['cancellationReason']).toBe(1);
  });
});
