/**
 * OrderCard thumbnail (DESIGN.md §13.18): the offer's photo (the copy taken
 * when the order was placed first), else the shop's photo, else the compact
 * automatic cover - one rule, `offerVisual`, the same as the offer card.
 */

import { EstablishmentType } from '@foodwaste/shared';
import { fireEvent, render } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';
import { Image } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { setAppDirection } from '@/i18n/direction';
import ar from '@/i18n/locales/ar.json';
import { makeOrder } from '@/test-utils/fixtures/order';

import { OrderCard } from '../OrderCard';

import type { Order } from '@foodwaste/shared';

jest.mock('@/hooks/usePressGuard', () => ({
  usePressGuard: (fn: () => void) => ({ guardedPress: fn, isGuarded: false }),
}));

const OFFER_PHOTO = 'https://example.test/offer.jpg';
const SHOP_PHOTO = 'https://example.test/establishment.jpg';
const HIDDEN = { includeHiddenElements: true } as const;
const noop = () => undefined;

const shop = (fields: Record<string, unknown> = {}) =>
  ({
    _id: 'est-1',
    name: 'Boulangerie Amel',
    type: EstablishmentType.BAKERY,
    images: [SHOP_PHOTO],
    ...fields,
  }) as Order['establishmentId'];

const renderCard = (order: Order) =>
  render(
    <ThemeProvider>
      <OrderCard order={order} onPress={noop} />
    </ThemeProvider>,
  );

const withPhotos = (offerImage: string | undefined, establishment: Order['establishmentId']) => {
  const base = makeOrder({ establishmentId: establishment });
  const [first, ...rest] = base.items;
  if (!first) throw new Error('fixture has no item');
  return {
    ...base,
    items: [{ ...first, offerId: 'offer-1', offerImage }, ...rest],
  } as Order;
};

const uris = (view: ReturnType<typeof renderCard>) =>
  view
    .UNSAFE_queryAllByType(Image)
    .map(el => (el.props['source'] as { uri?: string } | undefined)?.uri);

afterEach(async () => {
  setAppDirection('ltr');
  await i18next.changeLanguage('en');
});

describe('OrderCard thumbnail', () => {
  it('shows the offer photo first', () => {
    expect(uris(renderCard(withPhotos(OFFER_PHOTO, shop())))).toEqual([OFFER_PHOTO]);
  });

  it('shows the shop photo when the offer has none', () => {
    expect(uris(renderCard(withPhotos(undefined, shop())))).toEqual([SHOP_PHOTO]);
  });

  it('draws the compact cover for the shop type when neither has a photo', () => {
    const view = renderCard(withPhotos(undefined, shop({ images: [] })));
    expect(uris(view)).toEqual([]);
    expect(view.getByTestId('order-card-cover', HIDDEN)).toBeTruthy();
    // Compact: the icon only, no name line in a 64px box.
    expect(view.queryByTestId('order-card-cover-name', HIDDEN)).toBeNull();
  });

  it('draws the `other` cover for an unpopulated shop with no offer photo', () => {
    const view = renderCard(withPhotos(undefined, 'est-1'));
    expect(uris(view)).toEqual([]);
    expect(view.getByTestId('order-card-cover', HIDDEN)).toBeTruthy();
  });

  it('falls from a broken offer photo to the shop photo, then to the cover', () => {
    const view = renderCard(withPhotos(OFFER_PHOTO, shop()));
    fireEvent(view.UNSAFE_getAllByType(Image)[0]!, 'error');
    expect(uris(view)).toEqual([SHOP_PHOTO]);
    fireEvent(view.UNSAFE_getAllByType(Image)[0]!, 'error');
    expect(uris(view)).toEqual([]);
    expect(view.getByTestId('order-card-cover', HIDDEN)).toBeTruthy();
  });

  it('draws the cover in Arabic (RTL) too', async () => {
    i18next.addResourceBundle('ar', 'translation', ar, true, true);
    await i18next.changeLanguage('ar');
    setAppDirection('rtl');
    const view = renderCard(withPhotos(undefined, shop({ images: [], name: 'مخبزة أمل' })));
    expect(view.getByTestId('order-card-cover', HIDDEN)).toBeTruthy();
  });
});
