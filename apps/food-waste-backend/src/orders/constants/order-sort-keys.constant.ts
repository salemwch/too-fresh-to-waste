/**
 * The fields an order list can be sorted by, the customer's and merchant's
 * (`OrderQueryDto`) and the admin's (`AdminOrderQueryDto`). Each becomes a
 * `$sort` field name, so both DTOs check `sortBy` against this list.
 */
export const ORDER_SORT_KEYS = ['createdAt', 'pricing.total', 'status'] as const;

export type OrderSortKey = (typeof ORDER_SORT_KEYS)[number];
