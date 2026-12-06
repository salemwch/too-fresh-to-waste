/**
 * A favourite's raw offer document mapped to the card's list item carries the
 * shop's photo and type, so the card falls back to the shop photo and then the
 * automatic cover exactly as for the API's own card (DESIGN.md §13.18).
 */

import { EstablishmentType, offerVisual } from '@foodwaste/shared';

import { makeOffer } from '@/test-utils/fixtures/offer';

import { toOfferListItem } from '../toOfferListItem';

import type { Offer } from '@/features/offers/types';

const SHOP = { _id: 'est-1', name: 'Café El Medina', type: 'cafe' };

const doc = (fields: Partial<Offer>): Offer => makeOffer({ establishmentId: SHOP, ...fields });

describe('toOfferListItem (a favourite offer document)', () => {
  it('keeps the offer photo first', () => {
    const item = toOfferListItem(
      doc({
        images: ['https://cdn/offer.jpg'],
        establishmentId: { ...SHOP, images: ['https://cdn/shop.jpg'] },
      }),
      'Shop',
    );
    expect(item.image).toBe('https://cdn/offer.jpg');
    expect(offerVisual(item, item.establishment)).toEqual({
      kind: 'photo',
      url: 'https://cdn/offer.jpg',
    });
  });

  it('carries the shop photo, so a bag with none shows it', () => {
    const item = toOfferListItem(
      doc({ images: [], establishmentId: { ...SHOP, images: ['https://cdn/shop.jpg'] } }),
      'Shop',
    );
    expect(item.establishment.image).toBe('https://cdn/shop.jpg');
    expect(offerVisual(item, item.establishment)).toEqual({
      kind: 'photo',
      url: 'https://cdn/shop.jpg',
    });
  });

  it('carries the shop type and name, so neither photo draws the cover', () => {
    const item = toOfferListItem(
      doc({ images: [], establishmentId: { ...SHOP, images: [] } }),
      'Shop',
    );
    expect(item.establishment).not.toHaveProperty('image');
    expect(offerVisual(item, item.establishment)).toEqual({
      kind: 'cover',
      type: EstablishmentType.CAFE,
      name: 'Café El Medina',
    });
  });

  it('names an unknown stored type `other` and leaves out a missing one', () => {
    expect(
      toOfferListItem(doc({ establishmentId: { ...SHOP, type: 'space_station' } }), 'Shop')
        .establishment.type,
    ).toBe(EstablishmentType.OTHER);
    const { type: _omit, ...noType } = SHOP;
    expect(
      toOfferListItem(doc({ establishmentId: noType as typeof SHOP }), 'Shop').establishment,
    ).not.toHaveProperty('type');
  });

  it('draws an `other` cover named by the fallback for an unpopulated shop', () => {
    const item = toOfferListItem(doc({ images: [], establishmentId: 'est-1' }), 'Restaurant');
    expect(offerVisual(item, item.establishment)).toEqual({
      kind: 'cover',
      type: EstablishmentType.OTHER,
      name: 'Restaurant',
    });
  });
});
