/**
 * The status-bar protection's decisions, as numbers (DESIGN.md §19-E48).
 *
 * Offer details is the reference geometry: the sheet starts at 248 (290 photo,
 * 42 overlap) and the bar is 24 tall, so the sheet reaches the bar's lower edge
 * at 224 and the band fades in over 200..224.
 */

import {
  iconStyleForGround,
  protectionIconStyleAt,
  protectionInterpolation,
  protectionOpacityAt,
  protectionSideAt,
  protectionThreshold,
  type ProtectionGeometry,
} from '../protectionGeometry';

const OFFER: ProtectionGeometry = { contentTop: 248, barHeight: 24 };
const NO_HERO: ProtectionGeometry = { contentTop: 0, barHeight: 24 };
const ICONS = { hero: 'light', content: 'dark' } as const;

describe('protectionThreshold', () => {
  it('is where the content reaches the lower edge of the bar', () => {
    expect(protectionThreshold(OFFER)).toBe(224);
  });

  it('is 0 when the content starts under the bar (no hero)', () => {
    expect(protectionThreshold(NO_HERO)).toBe(0);
  });

  it('is 0 when the content starts inside the bar rather than below it', () => {
    expect(protectionThreshold({ contentTop: 10, barHeight: 24 })).toBe(0);
  });

  it.each([
    ['a NaN content top', { contentTop: Number.NaN, barHeight: 24 }, 0],
    ['an infinite content top', { contentTop: Number.POSITIVE_INFINITY, barHeight: 24 }, 0],
    ['a NaN bar height', { contentTop: 248, barHeight: Number.NaN }, 248],
    ['a negative bar height', { contentTop: 248, barHeight: -24 }, 248],
  ])('reads %s as 0 (protected by default)', (_label, geometry, expected) => {
    expect(protectionThreshold(geometry)).toBe(expected);
  });
});

describe('protectionInterpolation', () => {
  it('fades in over one bar height, ending at the threshold, clamped', () => {
    expect(protectionInterpolation(OFFER)).toEqual({
      inputRange: [200, 224],
      outputRange: [0, 1],
      extrapolate: 'clamp',
    });
  });

  it('is null (always opaque) with no hero', () => {
    expect(protectionInterpolation(NO_HERO)).toBeNull();
  });

  it('starts at 0 when the threshold is closer than one bar height', () => {
    expect(protectionInterpolation({ contentTop: 34, barHeight: 24 })?.inputRange).toEqual([0, 10]);
  });

  it('keeps a strictly increasing range when no inset is reported', () => {
    // interpolate() needs from < to; a zero-height bar still steps at 248.
    expect(protectionInterpolation({ contentTop: 248, barHeight: 0 })?.inputRange).toEqual([
      247, 248,
    ]);
  });

  it('follows a changed height: a taller bar moves both ends', () => {
    expect(protectionInterpolation({ contentTop: 248, barHeight: 48 })?.inputRange).toEqual([
      152, 200,
    ]);
  });
});

describe('protectionOpacityAt', () => {
  it.each([
    ['at rest', 0, 0],
    ['under negative overscroll', -60, 0],
    ['just before the fade', 199, 0],
    ['at the start of the fade', 200, 0],
    ['halfway through the fade', 212, 0.5],
    ['just before the threshold', 223, 23 / 24],
    ['at the threshold', 224, 1],
    ['past the threshold', 600, 1],
    ['for a NaN offset (read as rest)', Number.NaN, 0],
  ])('is right %s', (_label, offset, expected) => {
    expect(protectionOpacityAt(offset, OFFER)).toBeCloseTo(expected, 10);
  });

  it.each([0, -60, 224, 600])('is 1 at every offset with no hero (offset %d)', offset => {
    expect(protectionOpacityAt(offset, NO_HERO)).toBe(1);
  });

  it('moves with the geometry: the same offset reads differently once the bar grows', () => {
    expect(protectionOpacityAt(176, OFFER)).toBe(0);
    expect(protectionOpacityAt(176, { contentTop: 248, barHeight: 48 })).toBe(0.5);
  });
});

describe('protectionSideAt and protectionIconStyleAt', () => {
  it.each([
    ['at rest', 0, 'hero', 'light'],
    ['under negative overscroll', -60, 'hero', 'light'],
    ['inside the fade', 212, 'hero', 'light'],
    ['just before the threshold', 223.9, 'hero', 'light'],
    ['at the threshold', 224, 'content', 'dark'],
    ['past the threshold', 600, 'content', 'dark'],
  ] as const)('%s: %s side, %s icons', (_label, offset, side, icons) => {
    expect(protectionSideAt(offset, OFFER)).toBe(side);
    expect(protectionIconStyleAt(offset, OFFER, ICONS)).toBe(icons);
  });

  it('is the content side at every offset with no hero', () => {
    expect(protectionSideAt(-60, NO_HERO)).toBe('content');
    expect(protectionSideAt(0, NO_HERO)).toBe('content');
  });

  it('switches only where the band is fully opaque', () => {
    // The two decisions agree: the icons never flip over a half-painted band.
    for (let offset = -10; offset <= 300; offset += 1) {
      if (protectionSideAt(offset, OFFER) === 'content') {
        expect(protectionOpacityAt(offset, OFFER)).toBe(1);
      }
    }
  });
});

describe('iconStyleForGround', () => {
  it('puts dark icons on a light ground and light icons on a dark one', () => {
    expect(iconStyleForGround('light')).toBe('dark');
    expect(iconStyleForGround('dark')).toBe('light');
  });
});
