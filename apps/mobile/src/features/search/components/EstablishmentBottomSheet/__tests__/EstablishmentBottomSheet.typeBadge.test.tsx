/**
 * The establishment-type badge in the map sheet's header, in Arabic.
 *
 * The badge used to print `item.type` as it came from the API ("pastry_shop"),
 * in every language. It now names the category the home rail uses for that
 * type, and an unknown type lands on "Other". `establishmentTypeLabel.test.ts`
 * covers the mapping; this covers the sheet actually rendering it translated
 * rather than the raw value. The empty-state suite's fixture has no `type`, so
 * nothing else draws this badge at all.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';

import { EstablishmentBottomSheet } from '../EstablishmentBottomSheet';

import type { MapEstablishment, ProximitySearchResult } from '@/features/offers/hooks';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// Not under test, and the real card drags in react-redux (see emptyState test).
jest.mock('@/features/favorites', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FavoriteOfferCard: ({ testID }: { testID?: string }) =>
      mockReact.createElement(mockRN.View, { testID }),
    // Its own suite: FollowShopButton.test.tsx and the sheet's follow test.
    FollowShopButton: ({ testID }: { testID?: string }) =>
      mockReact.createElement(mockRN.View, { testID }),
  };
});

const withType = (type: string | undefined): ProximitySearchResult<MapEstablishment> =>
  ({
    distance: 1.2,
    item: {
      _id: 'est-1',
      name: 'Boulangerie Messadine',
      averageRating: 4.9,
      totalReviews: 12,
      activeOfferCount: 0,
      offers: [],
      ...(type !== undefined ? { type } : {}),
    },
  }) as unknown as ProximitySearchResult<MapEstablishment>;

const renderSheet = (selected: ProximitySearchResult<MapEstablishment>) =>
  render(
    <ThemeProvider defaultTheme='light'>
      <EstablishmentBottomSheet
        visible
        establishment={selected}
        onClose={jest.fn()}
        onOfferPress={jest.fn()}
      />
    </ThemeProvider>,
  );

beforeEach(async () => {
  await i18n.changeLanguage('ar');
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('EstablishmentBottomSheet type badge, in Arabic', () => {
  it.each([
    ['bakery', ar.establishmentCategories.bakery],
    ['pastry_shop', ar.establishmentCategories.pastry],
    ['fast_food', ar.establishmentCategories.fastFood],
    // Re-homed on "other" when the grocery category was retired.
    ['grocery_store', ar.establishmentCategories.other],
  ] as const)('names a %s by its category, never the raw type', (type, label) => {
    renderSheet(withType(type));

    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText(type)).toBeNull();
  });

  it('names a type this build does not know as "Other", not the raw value', () => {
    renderSheet(withType('space_bakery'));

    expect(screen.getByText(ar.establishmentCategories.other)).toBeTruthy();
    expect(screen.queryByText('space_bakery')).toBeNull();
    expect(screen.queryByText(/establishmentCategories\./u)).toBeNull();
  });

  it('draws no badge when the establishment has no type', () => {
    renderSheet(withType(undefined));

    // Positive check first, so the absence below cannot pass on a blank render.
    expect(screen.getByText('Boulangerie Messadine')).toBeTruthy();
    for (const label of Object.values(ar.establishmentCategories)) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });
});
