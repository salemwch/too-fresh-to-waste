/**
 * Setup for the Reassure perf run only (jest.perf.config.js). See
 * docs/decisions/0004-reassure-render-baselines.md.
 *
 * OfferCard is probed: every render of it costs one extra commit in Reassure's
 * count (src/test-utils/perf/renderProbe.tsx). The probe keeps the export as
 * memoised as the source made it, so removing `memo` from OfferCard, or handing
 * it an unstable prop, raises the count. Every import path reaches this one
 * file (the organisms barrel re-exports it), so every card in every perf test
 * is probed.
 */
jest.mock('./src/design-system/components/organisms/OfferCard/OfferCard', () => {
  const actual = jest.requireActual('./src/design-system/components/organisms/OfferCard/OfferCard');
  const { probeComponent } = require('./src/test-utils/perf/renderProbe');
  return { ...actual, OfferCard: probeComponent(actual.OfferCard) };
});

/*
 * The favourite heart on every card reads the favourites store, React Query
 * and the offline write queue. One stable answer keeps the card's own props
 * the only thing that can re-render it, and keeps those stores out of the
 * measured tree. Both paths are stubbed: FavoriteOfferCard imports the hooks
 * barrel, DeletedOfferCard the file.
 */
const mockFavoriteToggle = () => {
  const state = { toggle: async () => undefined, isFavorite: false, isLoading: false };
  return { useFavoriteToggle: () => state };
};
jest.mock('./src/features/favorites/hooks', () => mockFavoriteToggle());
jest.mock('./src/features/favorites/hooks/useFavoriteToggle', () => mockFavoriteToggle());

/*
 * "Follow shop" (FollowShopButton, on the map's shop sheet) reads the same
 * stores through its own file; stubbed the same way, with one stable answer.
 */
jest.mock('./src/features/favorites/hooks/useFollowShop', () => {
  const state = { toggle: async () => undefined, isFollowing: false, isLoading: false };
  return { useFollowShop: () => state };
});
