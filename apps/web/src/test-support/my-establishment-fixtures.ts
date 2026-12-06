import type { MyEstablishment, ShopOrdersState } from '@/types/dashboard';

/** A shop taking orders, as the server says it (`ShopOrdersStateDto`). */
export const OPEN_ORDERS_STATE: ShopOrdersState = Object.freeze({
  block: null,
  paused: false,
  pausedAt: null,
  publishingStopped: false,
  canPause: true,
  canResume: false,
});

/**
 * A shop as `GET /establishments/my-establishment` sends it: every field the
 * route always sends (`MyEstablishmentDto`), so a page under test reads the
 * shape it gets in production. Override what the test is about.
 */
export function myEstablishment(overrides: Partial<MyEstablishment> = {}): MyEstablishment {
  return {
    _id: 'shop-1',
    name: 'Boulangerie A',
    status: 'active',
    ordersState: OPEN_ORDERS_STATE,
    images: [],
    cuisineTypes: [],
    acceptsReservations: false,
    isVerified: true,
    averageRating: 0,
    totalReviews: 0,
    completedOrders: 0,
    subscriptionStatus: 'trial',
    ...overrides,
  };
}
