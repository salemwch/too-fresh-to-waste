/**
 * `ratesOf`: every rate over `sent`, each read from its own counter, the
 * sums (attributed, opt-out) from both of theirs, the successful purchase
 * net of its reversals (owner ruling R2); zeros, never NaN, when nothing was
 * sent. Each counter has its own value so a rate read from the
 * wrong counter, or a sum missing a term, shows (lens 4 #5).
 */
import { ratesOf, type StatCounts } from '../notification-stats.service';

const counts = (overrides: Partial<StatCounts> = {}): StatCounts => ({
  sent: 1000,
  opened: 300,
  attributedAfterOpen: 110,
  attributedWithoutOpen: 40,
  purchasedAfterOpen: 70,
  purchasedWithoutOpen: 20,
  purchaseReversed: 4,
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
      attributed: 0.15,
      purchase: 0.086,
      optOut: 0.008,
      optOutConsentRevoked: 0.005,
      optOutPushDisabled: 0.003,
      osPermissionRevoked: 0.002,
      favoriteRemoved: 0.009,
    });
  });

  it('nothing sent: every rate 0, never NaN or Infinity', () => {
    const rates = ratesOf(counts({ sent: 0 }));

    expect(Object.values(rates)).toEqual(Array.from({ length: 8 }, () => 0));
  });

  it('a reversal is taken off the successful purchases, never off the attributed orders', () => {
    const rates = ratesOf(
      counts({ purchasedAfterOpen: 1, purchasedWithoutOpen: 1, purchaseReversed: 2 }),
    );

    expect(rates.purchase).toBe(0);
    expect(rates.attributed).toBe(0.15);
  });

  it('more reversals than purchases (a lost increment): 0, never a negative rate', () => {
    expect(
      ratesOf(counts({ purchasedAfterOpen: 0, purchasedWithoutOpen: 0, purchaseReversed: 1 }))
        .purchase,
    ).toBe(0);
  });

  it('one sent: a rate is the counter itself', () => {
    expect(ratesOf(counts({ sent: 1, opened: 1 })).open).toBe(1);
  });
});
