/**
 * Home offer carousel render baselines (Reassure, `pnpm --filter
 * @foodwaste/mobile test:perf`). The gate is the render count: see
 * docs/decisions/0004-reassure-render-baselines.md.
 *
 * The row renders the real FavoriteOfferCard (memoised) around the probed
 * OfferCard; jest.perf.setup.js probes the card and stubs the favourite store.
 */

import { createRerenderHarness, measureProbedRenders } from '@/test-utils/perf/measure';
import { makeOfferListItems } from '@/test-utils/perf/offers';

import { HomeOfferSection } from '../HomeOfferSection';

import type { ComponentProps } from 'react';

// Reached through the molecules barrel (PasswordStrengthIndicator), not used here.
jest.mock('@/hooks/redux', () => ({ useAppDispatch: jest.fn(), useAppSelector: jest.fn() }));

/** A full carousel page: more offers than the row renders at first. */
const OFFER_COUNT = 10;

const noop = (): void => undefined;
const onOfferPress = (_offerId: string): void => undefined;

const props: ComponentProps<typeof HomeOfferSection> = {
  title: 'Urgent deals',
  offers: makeOfferListItems(OFFER_COUNT),
  isLoading: false,
  error: null,
  onRefetch: noop,
  onOfferPress,
  onSeeAllPress: noop,
  emptyMessage: 'No urgent deals right now',
  emptySubtext: 'Offers expiring within 1 hour will appear here',
  testIDPrefix: 'urgent',
};

describe('HomeOfferSection render count', () => {
  it(`mounts a row of ${OFFER_COUNT} offers`, async () => {
    await measureProbedRenders(<HomeOfferSection {...props} />, {
      // Reads only: a row that rendered no cards would measure nothing and pass.
      scenario: async view => {
        expect(view?.getAllByTestId(/^urgent-offer-/).length).toBeGreaterThan(0);
      },
    });
  });

  it('keeps its cards when a background refetch fails and the offers stay', async () => {
    const harness = createRerenderHarness(HomeOfferSection, props);

    await measureProbedRenders(harness.ui, {
      scenario: async () => {
        // The section re-renders (error changed) but shows the same offers, so
        // no card may render again.
        await harness.rerenderParent({ error: new Error('refetch failed') });
        await harness.rerenderParent({ error: null });
      },
    });
  });
});
