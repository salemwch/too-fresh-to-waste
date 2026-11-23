import type { PublicMerchantProfile } from '@/lib/public-api';

/**
 * A trading bakery past the 50-customer floor, with children's items and no
 * medicine yet: every block of the store page has something to show.
 */
export function storePageFixture(
  overrides: Partial<PublicMerchantProfile> = {},
): PublicMerchantProfile {
  return {
    slug: 'boulangerie-el-menzah-ariana',
    name: 'Boulangerie El Menzah',
    description: 'Pain et viennoiseries du quartier',
    type: 'bakery',
    city: 'Ariana',
    images: [],
    rating: { average: 4.7, count: 38 },
    tier: 'Ambassadeur',
    partnerSince: '2026-10',
    foundingPartner: true,
    trading: true,
    liveOffers: 3,
    customersServed: 168,
    peopleHelped: 172,
    impact: {
      bagsSaved: 412,
      mealsRecovered: 1187,
      foodKg: 498.6,
      co2Kg: 1246.5,
      waterLitres: 94734,
      treeYears: 56.66,
    },
    fund: {
      totalItems: 4,
      children: [
        { category: 'TSHIRTS', count: 3 },
        { category: 'PANTS', count: 1 },
      ],
      elderly: [],
    },
    testimonials: [
      {
        name: 'Yassine B.',
        rating: 5,
        tags: ['food', 'value'],
        comment: null,
        createdAt: '2026-11-10T10:00:00.000Z',
      },
      {
        name: null,
        rating: 4,
        tags: [],
        comment: 'Pain encore chaud à 19h',
        createdAt: '2026-10-10T10:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

/** A store that has just joined: nothing sold, no review, no city. */
export function newStoreFixture(): PublicMerchantProfile {
  return storePageFixture({
    name: 'Café du Lac',
    type: 'cafe',
    city: null,
    rating: null,
    tier: 'Apprenti',
    partnerSince: '2027-01',
    foundingPartner: false,
    liveOffers: 0,
    customersServed: null,
    peopleHelped: null,
    impact: { bagsSaved: 0, mealsRecovered: 0, foodKg: 0, co2Kg: 0, waterLitres: 0, treeYears: 0 },
    fund: { totalItems: 0, children: [], elderly: [] },
    testimonials: [],
  });
}
