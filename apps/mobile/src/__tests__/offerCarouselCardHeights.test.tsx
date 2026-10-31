/**
 * Every horizontal offer carousel keeps its cards one height (DESIGN.md §13.4).
 *
 * Three rows show OfferCard side by side: the Home carousels, Search's
 * establishment rows and Favorites' establishment rows. Each list gives every
 * cell the row's height, its tallest card's, and the card fills it. On an OPPO
 * CPH1937 (2026-10-29) the Home card did not fill it - cells 729px, cards 673px
 * and 717px - because a wrapped "• 8.8km" made one card a line taller.
 *
 * The fill lives in OfferCard, so a carousel gets it without doing anything; a
 * carousel can still lose it by giving its card a height, `flexGrow: 0` or
 * `alignSelf`. One table drives all three rows so none can drift (testing
 * rule 6), and each renders the real card through Card's pressable branch,
 * which is the branch a carousel uses.
 *
 * The cards are also one height before any layout - one hidden reserve holds
 * the text block at its longest (two title lines, shop, pickup line) whatever
 * the card says - so a taller card mounting mid-swipe cannot grow the row. Jest runs no layout, so this pins the style and structure that decide
 * it on device.
 */

import { render, within } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { HomeOfferSection } from '@/features/home/components/HomeOfferSection';
import { FavoriteEstablishmentRow } from '@/features/favorites/components/FavoriteEstablishmentRow';
import { EstablishmentOfferRow } from '@/features/search/components/EstablishmentOfferRow/EstablishmentOfferRow';

import type { FavoriteGroupItem } from '@/features/favorites/components/FavoriteEstablishmentRow';
import type { EstablishmentGroup } from '@/features/search/utils/groupOffers';

// Reached through the molecules barrel (PasswordStrengthIndicator), not used here.
jest.mock('@/hooks/redux', () => ({ useAppDispatch: jest.fn(), useAppSelector: jest.fn() }));

// FavoriteOfferCard adds only the favourite toggle; the card, its style and its
// Card branch are OfferCard's. Both import paths (the barrel, used by Home and
// Search, and the file, used by Favorites) get the real OfferCard.
jest.mock('@/features/favorites', () => ({
  FavoriteOfferCard: jest.requireActual<
    typeof import('@/design-system/components/organisms/OfferCard/OfferCard')
  >('@/design-system/components/organisms/OfferCard/OfferCard').OfferCard,
}));
// Every Favorites item here is live; the placeholder would only pull in the
// favourites toggle and its offline queue.
jest.mock('@/features/favorites/components/DeletedOfferCard', () => ({
  DeletedOfferCard: () => null,
}));
jest.mock('@/features/favorites/components/FavoriteOfferCard', () => ({
  FavoriteOfferCard: jest.requireActual<
    typeof import('@/design-system/components/organisms/OfferCard/OfferCard')
  >('@/design-system/components/organisms/OfferCard/OfferCard').OfferCard,
}));

/** The card variants that differed in height: one line, a wrapped window, a long title. */
const VARIANTS = [
  { id: 'a', title: 'Panier surprise gourmand', endTime: '16:30' },
  { id: 'b', title: 'Delicious Surprise Bag', endTime: '00:00' },
  { id: 'c', title: 'Grand panier du boulanger avec viennoiseries du matin', endTime: '16:30' },
] as const;

type Variant = (typeof VARIANTS)[number];

const listItem = (v: Variant) =>
  ({
    id: v.id,
    title: v.title,
    image: undefined,
    pricing: { originalPrice: 15, discountedPrice: 4.5, discountPercentage: 70, currency: 'TND' },
    availableQuantity: 5,
    availableUntil: '2099-01-01T23:00:00.000Z',
    pickupTimeSlots: [{ startTime: '10:47', endTime: v.endTime }],
    distance: 8800,
    status: 'active',
  }) as never;

/** Search's row takes proximity hits, mapped to list items inside the row. */
const searchHit = (v: Variant) =>
  ({
    item: {
      _id: v.id,
      title: v.title,
      establishmentId: 'e1',
      establishmentName: 'Boulangerie',
      establishmentLogo: null,
      images: [],
      pricing: { originalPrice: 15, discountedPrice: 4.5, discountPercentage: 70, currency: 'TND' },
      availableFrom: '2026-10-29T09:47:00.000Z',
      availableUntil: '2099-01-01T23:00:00.000Z',
      availableQuantity: 5,
    },
    distance: { value: 8.8, unit: 'kilometers', formatted: '8.8 km' },
    geoData: {},
  }) as never;

/** The variant under test goes first: a carousel mounts its first cards only. */
const ordered = (v: Variant) => [v, ...VARIANTS.filter(o => o !== v)];

const CAROUSELS: ReadonlyArray<{
  name: string;
  testID: (id: string) => string;
  render: (v: Variant) => React.ReactElement;
}> = [
  {
    name: 'Home carousel',
    testID: id => `pickup-today-offer-${id}`,
    render: v => (
      <HomeOfferSection
        title='Pickup Today'
        offers={ordered(v).map(listItem)}
        isLoading={false}
        error={null}
        onRefetch={jest.fn()}
        onOfferPress={jest.fn()}
        emptyMessage=''
        emptySubtext=''
        testIDPrefix='pickup-today'
      />
    ),
  },
  {
    name: 'Search establishment row',
    testID: id => `search-offer-${id}`,
    render: v => (
      <EstablishmentOfferRow
        group={
          {
            establishmentId: 'e1',
            establishmentName: 'Boulangerie',
            establishmentLogo: null,
            offers: ordered(v).map(searchHit),
          } as EstablishmentGroup
        }
        onOfferPress={jest.fn()}
      />
    ),
  },
  {
    name: 'Favorites establishment row',
    testID: id => `favorite-offer-${id}`,
    render: v => (
      <FavoriteEstablishmentRow
        group={{
          establishmentName: 'Boulangerie',
          items: ordered(v).map((o): FavoriteGroupItem => ({
            favoriteId: `f-${o.id}`,
            itemId: o.id,
            offer: listItem(o),
            isDeleted: false,
          })),
        }}
        onOfferPress={jest.fn()}
      />
    ),
  },
];

const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, unknown>;
const HIDDEN = { includeHiddenElements: true } as const;

describe.each(CAROUSELS)('$name', carousel => {
  it.each(VARIANTS.map(v => [v.id, v] as const))(
    'card %s fills the height of its row',
    (id, variant) => {
      const view = render(<ThemeProvider>{carousel.render(variant)}</ThemeProvider>);
      const style = flat(view.getByTestId(carousel.testID(id)).props['style']);

      expect(style['flexGrow']).toBe(1);
      // Any of these would size the card by itself again instead of by its row.
      expect(style['height']).toBeUndefined();
      expect(style['alignSelf']).toBeUndefined();
    },
  );

  it.each(VARIANTS.map(v => [v.id, v] as const))(
    'card %s reserves the same text block as every card in its row, so the row is one height before any layout',
    (id, variant) => {
      const view = render(<ThemeProvider>{carousel.render(variant)}</ThemeProvider>);
      // Hidden from screen readers, so the queries ask for hidden elements.
      // A reserve line: what it says and the line height it is set in.
      const linesOf = (reserve: ReturnType<typeof view.getByTestId>) =>
        within(reserve)
          .getAllByTestId('offer-card-line-reserve', HIDDEN)
          .map(line => [flat(line.props['style'])['lineHeight'], line.props['children']]);
      // The card under test mounts first; a virtualised row may not mount the
      // rest, and those it does mount must match it.
      const mounted = VARIANTS.map(v => carousel.testID(v.id)).filter(
        cardID => view.queryByTestId(`${cardID}-text-reserve`, HIDDEN) !== null,
      );
      const own = linesOf(view.getByTestId(`${carousel.testID(id)}-text-reserve`, HIDDEN));

      const title = within(view.getByTestId(`${carousel.testID(id)}-title-slot`)).getByText(
        variant.title,
      );

      // Two lines in the title's own type.
      expect(own[0]).toEqual([flat(title.props['style'])['lineHeight'], '\u00A0\n\u00A0']);
      for (const cardID of mounted) {
        expect(linesOf(view.getByTestId(`${cardID}-text-reserve`, HIDDEN))).toEqual(own);
        // No reserve among the shown lines: a one-line title has the shop
        // name right under it.
        expect(
          within(view.getByTestId(`${cardID}-text`)).queryAllByTestId(
            'offer-card-line-reserve',
            HIDDEN,
          ),
        ).toHaveLength(0);
      }
    },
  );
});
