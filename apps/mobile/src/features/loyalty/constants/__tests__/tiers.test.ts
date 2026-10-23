import {
  getTierConfig,
  getTierProgress,
  getPointsToNextTier,
  normalizeTier,
  tierLabel,
} from '../tiers';

import type { TierName } from '../../types/loyalty.types';
import type { Translate } from '@/i18n/translate';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

/**
 * A tier value that is typed as TierName but is not one at runtime: a tier
 * added on the server before this build knows it. Before normalizeTier, such a
 * value threw "Cannot read property 'minPoints' of undefined" on the Loyalty
 * screen.
 */
const UNKNOWN = 'Diamond' as TierName;

const ALL_TIERS: TierName[] = ['Bronze', 'Silver', 'Gold', 'Platinum'];

describe('normalizeTier', () => {
  it.each(ALL_TIERS)('leaves the known tier %s untouched', tier => {
    expect(normalizeTier(tier)).toBe(tier);
  });

  // What the API produced on device: 'silver' for Silver.
  it.each([
    ['silver', 'Silver'],
    ['GOLD', 'Gold'],
    ['platinum', 'Platinum'],
    ['BRONZE', 'Bronze'],
  ])('reads %p as the tier it names, whatever its case', (value, tier) => {
    expect(normalizeTier(value as TierName)).toBe(tier);
  });

  it.each(['Diamond', '', 'toString', 'constructor', undefined, null, 3])(
    'coerces the unrecognised value %p to Bronze',
    value => {
      expect(normalizeTier(value as unknown as TierName)).toBe('Bronze');
    },
  );
});

describe('tierLabel', () => {
  const LOCALES = { en, fr, ar } as const;
  /** Written out, not read from the module under test. */
  const LABEL: Record<TierName, keyof typeof en.loyalty.tiers> = {
    Bronze: 'bronze',
    Silver: 'silver',
    Gold: 'gold',
    Platinum: 'platinum',
  };
  const translateIn =
    (lng: string): Translate =>
    (key, options) =>
      i18n.t(key, { ...options, lng });

  describe.each(Object.entries(LOCALES))('in %s', (locale, bundle) => {
    const t = translateIn(locale);

    it.each(ALL_TIERS)('names %s in the language', tier => {
      expect(tierLabel(tier, t)).toBe(bundle.loyalty.tiers[LABEL[tier]]);
    });

    it('names a tier sent in another case as that tier', () => {
      expect(tierLabel('silver' as TierName, t)).toBe(bundle.loyalty.tiers.silver);
    });

    it('keeps the name the server sent for a tier this build does not know', () => {
      expect(tierLabel(UNKNOWN, t)).toBe('Diamond');
    });

    it.each(['', '   ', undefined, null])('reads no name (%p) as Bronze', value => {
      expect(tierLabel(value as unknown as TierName, t)).toBe(bundle.loyalty.tiers.bronze);
    });

    it('does not take an Object.prototype name for a tier', () => {
      expect(tierLabel('toString' as TierName, t)).toBe('toString');
    });
  });

  it('gives the four tiers four different names, so the checks above cannot pass on one', () => {
    expect(new Set(ALL_TIERS.map(tier => tierLabel(tier, translateIn('ar')))).size).toBe(4);
  });
});

describe('getTierConfig', () => {
  it.each(ALL_TIERS)('returns the matching config for %s', tier => {
    expect(getTierConfig(tier).name).toBe(tier);
  });

  it('falls back to Bronze for an unrecognised tier instead of returning undefined', () => {
    expect(getTierConfig(UNKNOWN).name).toBe('Bronze');
  });

  it('styles a tier sent in another case as that tier', () => {
    expect(getTierConfig('silver' as TierName).name).toBe('Silver');
  });
});

describe('getTierProgress', () => {
  it.each(ALL_TIERS)('returns a finite 0..1 value for %s', tier => {
    const progress = getTierProgress(tier, 250);
    expect(Number.isFinite(progress)).toBe(true);
    expect(progress).toBeGreaterThanOrEqual(0);
    expect(progress).toBeLessThanOrEqual(1);
  });

  it('does not throw on an unrecognised tier', () => {
    expect(() => getTierProgress(UNKNOWN, 250)).not.toThrow();
  });

  it('treats an unrecognised tier exactly as Bronze, not as progress toward Bronze', () => {
    // The old code produced indexOf === -1, cleared the top-tier guard, and
    // then indexed orderedTiers[0] - reporting progress toward Bronze from
    // Bronze. Asserting equality with Bronze pins the intended behaviour
    // rather than merely "does not throw".
    expect(getTierProgress(UNKNOWN, 250)).toBe(getTierProgress('Bronze', 250));
  });

  it('returns 1 at the top tier', () => {
    expect(getTierProgress('Platinum', 0)).toBe(1);
    expect(getTierProgress('Platinum', 999999)).toBe(1);
  });

  it('clamps below the tier floor and above the next tier', () => {
    expect(getTierProgress('Bronze', -100)).toBe(0);
    expect(getTierProgress('Bronze', 999999)).toBe(1);
  });

  it('is monotonic in points within a tier', () => {
    const low = getTierProgress('Bronze', 10);
    const high = getTierProgress('Bronze', 200);
    expect(high).toBeGreaterThanOrEqual(low);
    // Non-vacuous: the two must not both be a clamped constant.
    expect(high).toBeGreaterThan(low);
  });
});

describe('getPointsToNextTier', () => {
  it.each(ALL_TIERS)('returns a finite non-negative number for %s', tier => {
    const remaining = getPointsToNextTier(tier, 250);
    expect(Number.isFinite(remaining)).toBe(true);
    expect(remaining).toBeGreaterThanOrEqual(0);
  });

  it('does not throw on an unrecognised tier', () => {
    expect(() => getPointsToNextTier(UNKNOWN, 250)).not.toThrow();
  });

  it('treats an unrecognised tier exactly as Bronze', () => {
    expect(getPointsToNextTier(UNKNOWN, 250)).toBe(getPointsToNextTier('Bronze', 250));
  });

  it('returns 0 at the top tier', () => {
    expect(getPointsToNextTier('Platinum', 0)).toBe(0);
  });

  it('never returns a negative remainder once the next tier is passed', () => {
    expect(getPointsToNextTier('Bronze', 999999)).toBe(0);
  });
});
