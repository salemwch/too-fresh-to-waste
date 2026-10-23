/**
 * FavoriteEstablishmentRow - one establishment on the favourites screen.
 *
 * The header count read "1 offer" in Arabic (seen on a release build,
 * 2026-10-23) because it was `n === 1 ? 'offer' : 'offers'`. It now goes
 * through the offers.offerCount plural, so this renders the real row in each
 * language and checks the form the person reads. A deleted offer still has a
 * card (to remove it) but is not an offer you can buy, so it is not counted.
 */
import { render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';

import { FavoriteEstablishmentRow } from '../FavoriteEstablishmentRow';

import type {
  FavoriteEstablishmentGroupData,
  FavoriteGroupItem,
} from '../FavoriteEstablishmentRow';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
  };
});

// The cards have their own tests; rendering them would pull in the favourites
// store and image stack.
jest.mock('../FavoriteOfferCard', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FavoriteOfferCard: ({ testID }: { testID: string }) =>
      mockReact.createElement(mockRN.View, { testID }),
  };
});
jest.mock('../DeletedOfferCard', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    DeletedOfferCard: () => mockReact.createElement(mockRN.View, { testID: 'deleted-offer' }),
  };
});

const live = (id: string): FavoriteGroupItem => ({
  favoriteId: `f-${id}`,
  offer: { id } as FavoriteGroupItem['offer'],
  isDeleted: false,
});
const deleted = (id: string): FavoriteGroupItem => ({
  favoriteId: `f-${id}`,
  offer: null,
  isDeleted: true,
});

const group = (...items: FavoriteGroupItem[]): FavoriteEstablishmentGroupData => ({
  establishmentName: 'Boulangerie',
  items,
});

const renderRow = (data: FavoriteEstablishmentGroupData) =>
  render(
    <FavoriteEstablishmentRow group={data} onOfferPress={jest.fn()} onRemoveDeleted={jest.fn()} />,
  );

afterEach(async () => {
  await i18n.changeLanguage('en');
});

const CASES: ReadonlyArray<[string, FavoriteGroupItem[], string]> = [
  ['en', [live('a')], '1 offer'],
  ['en', [live('a'), live('b')], '2 offers'],
  ['fr', [live('a')], '1 offre'],
  ['fr', [live('a'), live('b')], '2 offres'],
  ['ar', [live('a')], 'عرض واحد'],
  ['ar', [live('a'), live('b')], 'عرضان'],
  ['ar', [live('a'), live('b'), live('c')], '3 عروض'],
  // Only deleted offers left: zero, in the form each language uses for it.
  ['en', [deleted('x')], '0 offers'],
  ['fr', [deleted('x')], '0 offre'],
  ['ar', [deleted('x')], 'لا توجد عروض'],
  // One live and one deleted is one offer, not two.
  ['ar', [live('a'), deleted('x')], 'عرض واحد'],
];

it.each(CASES)('in %s, %j reads "%s"', async (locale, items, expected) => {
  await i18n.changeLanguage(locale);

  const { getByText, queryByText } = renderRow(group(...items));

  expect(getByText(expected)).toBeTruthy();
  expect(queryByText(/offers?\.offerCount/u)).toBeNull();
});

// Two items: the carousel renders two up front (initialNumToRender).
it('still shows a card for a deleted offer, so it can be removed', () => {
  const { getByTestId, getAllByTestId } = renderRow(group(deleted('x'), live('a')));

  expect(getByTestId('favorite-offer-a')).toBeTruthy();
  expect(getAllByTestId('deleted-offer')).toHaveLength(1);
});
