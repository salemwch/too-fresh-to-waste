/**
 * The card's shop fields the presenter writes from a joined or populated
 * establishment (DESIGN.md §13.18): its own first photo as `image` and its
 * type. The pipelines already leave out an unusable photo (`firstShopPhoto`,
 * proved against MongoDB in offer-card-shop-photo.integration.spec.ts); these
 * are the values a pipeline cannot produce but a hand-built object could.
 */
import { EstablishmentType } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { OfferPresenter } from '../offer.presenter';

type Offer = Parameters<typeof OfferPresenter.toCardDto>[0];

const baseOffer = (extra: Record<string, unknown>): Offer =>
  ({
    _id: new Types.ObjectId(),
    title: 'Panier',
    type: 'surprise_bag',
    images: [],
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 5,
    soldQuantity: 0,
    reservedQuantity: 0,
    availableFrom: new Date('2026-12-06T08:00:00Z'),
    availableUntil: new Date('2026-12-06T18:00:00Z'),
    status: 'active',
    _ownerProfileImage: 'https://img.test/owner.jpg',
    ...extra,
  }) as unknown as Offer;

const shopOf = (extra: Record<string, unknown>) =>
  OfferPresenter.toCardDto(baseOffer(extra)).establishment;

describe.each([
  ['a joined shop (`establishment`)', (shop: Record<string, unknown>) => ({ establishment: shop })],
  [
    'a populated shop (`establishmentId`)',
    (shop: Record<string, unknown>) => ({ establishmentId: shop }),
  ],
])('the card shop, from %s', (_source, place) => {
  it('carries its photo and type, and keeps the owner picture apart', () => {
    expect(
      shopOf(place({ name: 'Le Four', image: 'https://img.test/shop.jpg', type: 'bakery' })),
    ).toEqual({
      name: 'Le Four',
      averageRating: undefined,
      totalReviews: undefined,
      profileImage: 'https://img.test/owner.jpg',
      image: 'https://img.test/shop.jpg',
      type: EstablishmentType.BAKERY,
    });
  });

  it.each([null, 42, ['https://img.test/shop.jpg'], { url: 'x' }])(
    'leaves out an image that is not a string (%p)',
    image => {
      expect(shopOf(place({ name: 'Le Four', image, type: 'bakery' })).image).toBeUndefined();
    },
  );

  it('reads a type this build does not know as other', () => {
    expect(shopOf(place({ name: 'Le Four', type: 'food_truck' })).type).toBe(
      EstablishmentType.OTHER,
    );
  });

  it.each([undefined, null, 3])('leaves out a type that is not a string (%p)', type => {
    expect(shopOf(place({ name: 'Le Four', type })).type).toBeUndefined();
  });
});

it('a shop that is only an id gives no photo and no type', () => {
  const shop = shopOf({ establishmentId: new Types.ObjectId() });

  expect(shop).toEqual({ name: 'Establishment', profileImage: 'https://img.test/owner.jpg' });
});
