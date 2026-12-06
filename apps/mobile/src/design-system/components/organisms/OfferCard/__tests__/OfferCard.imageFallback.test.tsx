/**
 * OfferCard - what fills the image box (DESIGN.md §13.18): the offer photo,
 * else the shop's photo, else the automatic cover. Never an external
 * placeholder site.
 *
 * The card loads the optimized URL first and falls back to the raw URL on
 * error. With Supabase transforms off (`SUPABASE_IMAGE_TRANSFORMS_ENABLED`),
 * the optimized URL IS the raw URL, so a failure there has nothing different
 * to retry and goes straight to the next choice.
 */

import { EstablishmentType } from '@foodwaste/shared';
import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Image } from 'react-native';

import i18n from '@/i18n';
import { setAppDirection } from '@/i18n/direction';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';

import { ThemeProvider } from '../../../../providers';
import { ShimmerBlock } from '../../../atoms/ShimmerBlock/ShimmerBlock';
import { OfferCard } from '../OfferCard';

/** The cover is hidden from the reader inside the card, so queries must include it. */
const HIDDEN = { includeHiddenElements: true } as const;

const OFFER_PHOTO = 'https://abc.supabase.co/storage/v1/object/public/uploads/offers/bag.jpg';
const SHOP_PHOTO = 'https://abc.supabase.co/storage/v1/object/public/uploads/shops/front.jpg';

// Fixture shape follows FavoriteOfferCard.memo.test.tsx: only the fields the
// card reads on this path.
const offerWith = (image: string | undefined, establishment: Record<string, unknown> = {}) =>
  ({
    id: 'o1',
    title: 'Surprise Bag',
    image,
    pricing: { originalPrice: 30, discountedPrice: 10, discountPercentage: 67, currency: 'TND' },
    availableQuantity: 3,
    availableUntil: '2099-01-01T18:00:00.000Z',
    status: 'active',
    establishment: { name: 'Boulangerie Amel', type: EstablishmentType.BAKERY, ...establishment },
  }) as never;

const renderCard = (image: string | undefined, establishment: Record<string, unknown> = {}) =>
  render(
    <ThemeProvider>
      <OfferCard offer={offerWith(image, establishment)} showEstablishment={false} />
    </ThemeProvider>,
  );

const images = (view: ReturnType<typeof renderCard>) =>
  view
    .UNSAFE_queryAllByType(Image)
    .map(el => (el.props['source'] as { uri?: string } | undefined)?.uri);

const imageWith = (view: ReturnType<typeof renderCard>, uri: string) => {
  const match = view
    .UNSAFE_getAllByType(Image)
    .find(el => (el.props['source'] as { uri?: string } | undefined)?.uri === uri);
  if (!match) throw new Error(`no image rendered with uri ${uri}`);
  return match;
};

afterEach(async () => {
  setAppDirection('ltr');
  await i18n.changeLanguage('en');
});

describe('OfferCard image box', () => {
  it('shows the offer photo first, even when the shop has one', () => {
    const view = renderCard(OFFER_PHOTO, { image: SHOP_PHOTO });
    expect(images(view)).toEqual([OFFER_PHOTO]);
    expect(view.queryByTestId('offer-card-cover', HIDDEN)).toBeNull();
  });

  it('shows the shop photo when the offer has none', () => {
    const view = renderCard(undefined, { image: SHOP_PHOTO });
    expect(images(view)).toEqual([SHOP_PHOTO]);
    expect(view.queryByTestId('offer-card-cover', HIDDEN)).toBeNull();
  });

  it('draws the cover with the shop name and type when neither has a photo', () => {
    const view = renderCard(undefined);
    expect(images(view)).toEqual([]);
    expect(view.getByTestId('offer-card-cover-name', HIDDEN)).toHaveTextContent('Boulangerie Amel');
    expect(view.getByTestId('offer-card-cover-type', HIDDEN)).toHaveTextContent(
      en.establishmentTypes.bakery,
    );
    // No shimmer over a drawing that has nothing to load.
    expect(view.UNSAFE_queryAllByType(ShimmerBlock)).toHaveLength(0);
  });

  it('never asks an external placeholder site for a picture', () => {
    const view = renderCard(undefined);
    expect(images(view).some(uri => uri?.includes('placeholder'))).toBe(false);
  });

  it('hides the cover from the reader: the card is one labelled button', () => {
    const cover = renderCard(undefined).getByTestId('offer-card-cover', HIDDEN);
    expect(cover.props).toMatchObject({ importantForAccessibility: 'no-hide-descendants' });
  });

  it('shows the shimmer until a photo settles', () => {
    const view = renderCard(OFFER_PHOTO);
    expect(view.UNSAFE_queryAllByType(ShimmerBlock).length).toBeGreaterThan(0);
    fireEvent(imageWith(view, OFFER_PHOTO), 'load');
    expect(view.UNSAFE_queryAllByType(ShimmerBlock)).toHaveLength(0);
  });

  it('draws the cover when the only photo fails to load, without asking twice', () => {
    const view = renderCard(OFFER_PHOTO);
    fireEvent(imageWith(view, OFFER_PHOTO), 'error');
    expect(images(view)).toEqual([]);
    expect(view.getByTestId('offer-card-cover-name', HIDDEN)).toHaveTextContent('Boulangerie Amel');
    expect(view.UNSAFE_queryAllByType(ShimmerBlock)).toHaveLength(0);
  });

  it('falls from a broken offer photo to the shop photo, then to the cover', () => {
    const view = renderCard(OFFER_PHOTO, { image: SHOP_PHOTO });
    fireEvent(imageWith(view, OFFER_PHOTO), 'error');
    expect(images(view)).toEqual([SHOP_PHOTO]);
    fireEvent(imageWith(view, SHOP_PHOTO), 'error');
    expect(images(view)).toEqual([]);
    expect(view.getByTestId('offer-card-cover', HIDDEN)).toBeTruthy();
  });

  it('draws a type this build does not know as `other`', () => {
    const view = renderCard(undefined, { type: 'space_station' });
    expect(view.getByTestId('offer-card-cover-type', HIDDEN)).toHaveTextContent(
      en.establishmentTypes.other,
    );
  });

  it('draws the cover in Arabic (RTL) with the Arabic name and type label', async () => {
    await i18n.changeLanguage('ar');
    setAppDirection('rtl');
    const view = renderCard(undefined, { name: 'مخبزة أمل' });
    expect(view.getByTestId('offer-card-cover-name', HIDDEN)).toHaveTextContent('مخبزة أمل');
    expect(view.getByTestId('offer-card-cover-type', HIDDEN)).toHaveTextContent(
      ar.establishmentTypes.bakery,
    );
  });
});
