/** The two directions a list can be sorted in, as a query string sends them. */
export const SORT_ORDERS = ['asc', 'desc'] as const;

export type SortOrder = (typeof SORT_ORDERS)[number];
