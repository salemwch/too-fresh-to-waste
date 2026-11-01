/**
 * OfferCard render baselines (Reassure, `pnpm --filter @foodwaste/mobile
 * test:perf`). The gate is the render count, not the duration: see
 * docs/decisions/0004-reassure-render-baselines.md.
 *
 * OfferCard is probed (jest.perf.setup.js): each commit it renders in costs one
 * extra commit, so a re-render the card should have skipped raises the count.
 */

import { createRerenderHarness, measureProbedRenders } from '@/test-utils/perf/measure';
import { makeOfferListItem } from '@/test-utils/perf/offers';

import { OfferCard } from '../OfferCard';

import type { OfferCardProps } from '../OfferCard.types';

// Module-level and stable, like a caller's useCallback'd handlers.
const onPress = (): void => undefined;
const onFavorite = (): void => undefined;

const props: OfferCardProps = {
  offer: makeOfferListItem(1),
  onPress,
  onFavorite,
  imageAspectRatio: 1.8,
};

describe('OfferCard render count', () => {
  it('mounts', async () => {
    await measureProbedRenders(<OfferCard {...props} />);
  });

  it('skips a parent re-render that passes the same props', async () => {
    const harness = createRerenderHarness(OfferCard, props);

    await measureProbedRenders(harness.ui, {
      scenario: async () => {
        await harness.rerenderParent();
        await harness.rerenderParent();
      },
    });
  });
});
