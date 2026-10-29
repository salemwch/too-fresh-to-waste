/**
 * The home screen's section list, as a pure function.
 *
 * WHY THIS IS NOT INLINE IN HomeScreen
 * ------------------------------------
 * The order of these sections is a product decision — the category rail sits
 * directly under the search bar so the two read as one control group, and above
 * the impact banner so it stays over the fold. Getting that wrong renders
 * perfectly and is wrong anyway.
 *
 * Inline in a `useMemo`, the only way to verify it is to mount the whole
 * screen, which needs navigation, Redux, TanStack Query, location and six
 * modals stubbed. That test would be slow, brittle, and would fail for reasons
 * unrelated to section order — so in practice it would not be written, and the
 * ordering would ship unverified.
 *
 * Extracted, it is a pure function the tests can call directly. Same pattern
 * as `navigation/utils/canRenderNavigator`.
 */

/** Every section the home screen can render, in no particular order. */
export type HomeSectionType =
  | 'searchBar'
  | 'categoryRail'
  | 'heroCarousel'
  | 'urgentOffers'
  | 'hottestDeals'
  | 'pickupToday'
  | 'pickupTomorrow';

export interface HomeSection {
  id: HomeSectionType;
  type: HomeSectionType;
}

/**
 * Sections present on every render, in display order.
 *
 * Frozen at module scope: `buildHomeSections` returns a copy, so a caller
 * cannot mutate the canonical order for everyone else.
 */
const ALWAYS_PRESENT: readonly HomeSectionType[] = Object.freeze([
  'searchBar',
  // Directly under the search bar on purpose. The rail and the search field are
  // two ways to narrow the same list, so they belong in one visual group; and
  // at ~56px it keeps the first offer carousel above the fold on a 6.1" screen.
  'categoryRail',
  // Impact and prize, side by side in one swipeable row. They were two
  // stacked full-width banners costing ~200dp before the first deal was
  // visible; on a 360dp phone that pushed Urgent Deals below the fold.
  'heroCarousel',
  'urgentOffers',
  'hottestDeals',
  'pickupToday',
  'pickupTomorrow',
]);

/**
 * Build the home screen's section descriptors.
 *
 * No location section. Home once had a location banner ("Enable location" /
 * "Not now") beside the first-run location modal. The modal is decided after
 * async storage reads, so the banner showed first and was then replaced by the
 * modal: two prompts for one permission. The modal owns first run, and the
 * header's location picker changes the place afterwards (removed 2026-10-28).
 */
export const buildHomeSections = (): HomeSection[] =>
  ALWAYS_PRESENT.map(type => ({ id: type, type }));
