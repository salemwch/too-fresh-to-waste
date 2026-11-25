/**
 * @jest-environment node
 *
 * The Heroes Wall's pure decisions: what each tab shows and in what order,
 * which cities "By city" offers and the badge colour per rank. Which photos
 * the optimiser may serve, and the initial: src/lib/__tests__/photo.test.ts.
 */
import type { PublicHero } from '@/types/public';

import { TOP_CONTRIBUTORS, citiesOf, heroesForView, rankBadgeTone } from '../_components/hero-wall';

const hero = (over: Partial<PublicHero> & Pick<PublicHero, 'rank'>): PublicHero => ({
  displayName: `Hero ${over.rank}`,
  photoUrl: null,
  city: 'Sousse',
  bagsSaved: 10,
  carbonAvoidedKg: 40,
  heroSince: '2026-09-01',
  ...over,
});

const WALL: readonly PublicHero[] = Object.freeze([
  hero({ rank: 1, city: 'Sousse', heroSince: '2026-07-02' }),
  hero({ rank: 2, city: 'Monastir', heroSince: '2026-10-09' }),
  hero({ rank: 3, city: 'Tunis', heroSince: '2026-08-15' }),
  hero({ rank: 4, city: 'Sousse', heroSince: '2026-10-09' }),
  hero({ rank: 5, city: null, heroSince: '2026-10-14' }),
]);

const ranks = (list: PublicHero[]) => list.map(h => h.rank);

describe('heroesForView', () => {
  it('"all" keeps the wall ranking, whatever order the list arrived in', () => {
    const shuffled = [WALL[3], WALL[0], WALL[4], WALL[2], WALL[1]] as PublicHero[];
    expect(ranks(heroesForView(shuffled, 'all', ''))).toEqual([1, 2, 3, 4, 5]);
  });

  it(`"top" shows the first ${TOP_CONTRIBUTORS} of the ranking, and everyone when there are fewer`, () => {
    const many = Array.from({ length: 14 }, (_, i) => hero({ rank: 14 - i }));
    expect(ranks(heroesForView(many, 'top', ''))).toEqual(
      Array.from({ length: TOP_CONTRIBUTORS }, (_, i) => i + 1),
    );
    expect(ranks(heroesForView(WALL, 'top', ''))).toEqual([1, 2, 3, 4, 5]);
  });

  it('"newest" puts the latest arrivals first, breaking same-day ties by rank', () => {
    // 5 joined on 10-14; 2 and 4 both on 10-09, so 2 (higher on the wall) first -
    // even when 4 arrives first, which a stable sort alone would keep.
    const fourBeforeTwo = [WALL[3], WALL[0], WALL[1], WALL[4], WALL[2]] as PublicHero[];
    expect(ranks(heroesForView(fourBeforeTwo, 'newest', ''))).toEqual([5, 2, 4, 3, 1]);
  });

  it('"city" keeps only that city, by rank', () => {
    expect(ranks(heroesForView(WALL, 'city', 'Sousse'))).toEqual([1, 4]);
    expect(heroesForView(WALL, 'city', 'Sfax')).toEqual([]);
  });

  it('never sorts the cached list in place', () => {
    // WALL is frozen: an in-place sort would throw here.
    for (const view of ['all', 'top', 'newest', 'city'] as const) {
      expect(() => heroesForView(WALL, view, 'Sousse')).not.toThrow();
    }
    expect(ranks([...WALL])).toEqual([1, 2, 3, 4, 5]);
  });

  it('returns nothing for an empty wall in every tab', () => {
    for (const view of ['all', 'top', 'newest', 'city'] as const) {
      expect(heroesForView([], view, '')).toEqual([]);
    }
  });
});

describe('citiesOf', () => {
  it('lists each city once, most heroes first, then by name', () => {
    expect(citiesOf(WALL, 'en')).toEqual([
      { city: 'Sousse', count: 2 },
      { city: 'Monastir', count: 1 },
      { city: 'Tunis', count: 1 },
    ]);
  });

  it('offers no option for heroes with no known city, so no option can match nobody', () => {
    expect(citiesOf([hero({ rank: 1, city: null })], 'en')).toEqual([]);
    expect(citiesOf([], 'en')).toEqual([]);
  });
});

describe('rankBadgeTone', () => {
  it('alternates gold and teal down the wall, gold first, as the mockup draws it', () => {
    expect([1, 2, 3, 4, 5, 100].map(rankBadgeTone)).toEqual([
      'gold',
      'teal',
      'gold',
      'teal',
      'gold',
      'teal',
    ]);
  });
});
