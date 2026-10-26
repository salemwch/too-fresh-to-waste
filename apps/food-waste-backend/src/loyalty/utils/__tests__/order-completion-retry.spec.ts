/**
 * The order-completion retries must all run while a referral that the order
 * fed is still PENDING: the nightly sweep expires a referral
 * `REFERRAL_EVENT_GRACE_MS` past its deadline, and an order completed just
 * before the deadline whose friend or business count is retried after that
 * would lose its count. Checked here, not by a comment beside either value.
 */
import { REFERRAL_EVENT_GRACE_MS } from '../../services/gamification.service';
import { ORDER_COMPLETION_RETRY_DELAYS_MS } from '../order-points-row.util';

/** The sweep runs every 5 minutes: a retry can run up to that late. */
const SWEEP_PERIOD_MS = 5 * 60 * 1000;

describe('order-completion retry schedule', () => {
  it('the last retry, run as late as the sweep allows, comes before a referral is expired', () => {
    const lastRetry =
      ORDER_COMPLETION_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0) +
      ORDER_COMPLETION_RETRY_DELAYS_MS.length * SWEEP_PERIOD_MS;

    expect(lastRetry).toBeLessThan(REFERRAL_EVENT_GRACE_MS);
  });

  it('retries at least once, each later than the one before', () => {
    expect(ORDER_COMPLETION_RETRY_DELAYS_MS.length).toBeGreaterThan(0);
    for (const [i, delay] of ORDER_COMPLETION_RETRY_DELAYS_MS.entries()) {
      expect(delay).toBeGreaterThan(i === 0 ? 0 : (ORDER_COMPLETION_RETRY_DELAYS_MS[i - 1] ?? 0));
    }
  });
});
