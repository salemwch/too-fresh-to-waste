import type { AdminEstablishment, AdminEstablishmentDetail } from '@/types/admin';

/**
 * An establishment as the admin establishment routes send it: every field the
 * API always sends (`AdminEstablishmentResponseDto`), so a page under test
 * reads the shape it gets in production. Override what the test is about.
 */
export function adminEstablishment(
  overrides: Partial<AdminEstablishment> = {},
): AdminEstablishment {
  return {
    id: 'a',
    name: 'Shop a',
    description: '',
    email: 'shop@example.tn',
    phone: '+21620000000',
    type: 'bakery',
    status: 'pending',
    locationSource: 'google_places',
    address: {
      street: 'Rue du Lac Biwa',
      city: 'Tunis',
      postalCode: '1053',
      country: 'Tunisia',
      coordinates: { latitude: 36.8381, longitude: 10.2399 },
    },
    isVerified: false,
    averageRating: 0,
    totalReviews: 0,
    ownerId: 'owner-a',
    owner: { id: 'owner-a', firstName: 'Salma', lastName: 'Trabelsi', email: 'owner@example.tn' },
    createdAt: '2026-11-09T10:00:00.000Z',
    updatedAt: '2026-11-09T10:00:00.000Z',
    subscriptionStatus: 'trial',
    ...overrides,
  };
}

/** `GET /admin/establishments/:id`: the establishment, with nothing stopping it today by default. */
export function adminEstablishmentDetail(
  overrides: Partial<AdminEstablishmentDetail> = {},
): AdminEstablishmentDetail {
  return { ...adminEstablishment(), publishingStop: null, ...overrides };
}
