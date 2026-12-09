/**
 * The order-completion retry schedule: at least one retry, each waiting longer
 * than the one before.
 */
import { ORDER_COMPLETION_RETRY_DELAYS_MS } from '../order-points-row.util';

describe('order-completion retry schedule', () => {
  it('retries at least once, each later than the one before', () => {
    expect(ORDER_COMPLETION_RETRY_DELAYS_MS.length).toBeGreaterThan(0);
    for (const [i, delay] of ORDER_COMPLETION_RETRY_DELAYS_MS.entries()) {
      expect(delay).toBeGreaterThan(i === 0 ? 0 : (ORDER_COMPLETION_RETRY_DELAYS_MS[i - 1] ?? 0));
    }
  });
});
