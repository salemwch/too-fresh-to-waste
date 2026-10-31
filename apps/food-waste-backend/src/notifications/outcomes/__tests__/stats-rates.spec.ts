/**
 * `ratesOf`: every rate over `sent`, each read from its own counter, the two
 * sums (purchase, opt-out) from both of theirs; zeros, never NaN, when
 * nothing was sent. Each counter has its own value so a rate read from the
 * wrong counter, or a sum missing a term, shows (lens 4 #5).
 */
import { ratesOf, type StatCounts } from '../notification-stats.service';

const counts = (overrides: Partial<StatCounts> = {}): StatCounts => ({
  sent: 1000,
  opened: 300,
  purchasedAfterOpen: 70,
  purchasedWithoutOpen: 20,
  optOutConsentRevoked: 5,
  optOutPushDisabled: 3,
  osPermissionRevoked: 2,
  favoriteRemoved: 9,
  skipped: { cap_reached: 400 },
  failed: { no_device: 50 },
  unknown: { ambiguous: 60 },
  ...overrides,
});

describe('ratesOf', () => {
  it('each rate from its own counter over sent; skipped, failed and unknown in none', () => {
    expect(ratesOf(counts())).toEqual({
      open: 0.3,
      purchaseAfterOpen: 0.07,
      purchaseWithoutOpen: 0.02,
      purchase: 0.09,
      optOut: 0.008,
      optOutConsentRevoked: 0.005,
      optOutPushDisabled: 0.003,
      osPermissionRevoked: 0.002,
      favoriteRemoved: 0.009,
    });
  });

  it('nothing sent: every rate 0, never NaN or Infinity', () => {
    const rates = ratesOf(counts({ sent: 0 }));

    expect(Object.values(rates)).toEqual(Array.from({ length: 9 }, () => 0));
  });

  it('one sent: a rate is the counter itself', () => {
    expect(ratesOf(counts({ sent: 1, opened: 1 })).open).toBe(1);
  });
});
