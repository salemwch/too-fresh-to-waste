/**
 * Home screen section order.
 *
 * WHY THIS EXISTS
 * ---------------
 * The category rail was added by inserting a descriptor into this list and a
 * case into the render switch. Both are easy to get subtly wrong in ways that
 * nothing else catches:
 *
 *   - a descriptor with no matching `case` renders `null` — a silent blank gap
 *     where the rail should be, with no error anywhere;
 *   - a `case` with no descriptor never runs at all, so the feature is simply
 *     absent while every unit test for the component itself still passes;
 *   - the wrong index puts the rail below the impact banner or the bag goal,
 *     which renders perfectly and is still wrong.
 *
 * Mounting the real HomeScreen to check this would mean stubbing navigation,
 * Redux, TanStack Query, location and six modals — a test that fails for
 * reasons unrelated to what it claims to cover. So the order is a pure
 * function, checked here.
 */

import { buildHomeSections } from '../homeSections';

import type { HomeSectionType } from '../homeSections';

const ids = () => buildHomeSections().map(s => s.id);

const SECTIONS: HomeSectionType[] = [
  'searchBar',
  'categoryRail',
  'heroCarousel',
  'urgentOffers',
  'hottestDeals',
  'pickupToday',
  'pickupTomorrow',
];

describe('buildHomeSections', () => {
  it('lists the sections in display order', () => {
    expect(ids()).toEqual(SECTIONS);
  });

  it('opens with the search bar, with no location card above it', () => {
    // A location banner once sat here and flashed up before the first-run
    // location modal replaced it: two prompts for one permission.
    expect(ids()[0]).toBe('searchBar');
  });

  // ==========================================================================
  // The rail's position
  // ==========================================================================

  describe('category rail placement', () => {
    it('sits immediately after the search bar', () => {
      const list = ids();
      expect(list.indexOf('categoryRail')).toBe(list.indexOf('searchBar') + 1);
    });

    it('sits above the impact banner and the bag goal', () => {
      const list = ids();
      expect(list.indexOf('categoryRail')).toBeLessThan(list.indexOf('heroCarousel'));
    });

    it('sits above every offer carousel, so it is reachable without scrolling', () => {
      const list = ids();
      const carousels: HomeSectionType[] = [
        'urgentOffers',
        'hottestDeals',
        'pickupToday',
        'pickupTomorrow',
      ];
      for (const carousel of carousels) {
        expect(list.indexOf('categoryRail')).toBeLessThan(list.indexOf(carousel));
      }
    });
  });

  // ==========================================================================
  // FlashList contract
  // ==========================================================================

  describe('FlashList contract', () => {
    it('gives every section a unique id, since id is the keyExtractor', () => {
      const list = ids();
      expect(new Set(list).size).toBe(list.length);
    });

    it('keeps id and type in step', () => {
      // `renderSection` switches on `type` while FlashList keys on `id`. If they
      // diverge, a cell renders another section's content under its own key.
      for (const section of buildHomeSections()) {
        expect(section.id).toBe(section.type);
      }
    });

    it('returns a fresh array so a caller cannot mutate the canonical order', () => {
      const first = buildHomeSections();
      first.length = 0;

      expect(buildHomeSections()).toHaveLength(SECTIONS.length);
    });
  });
});
