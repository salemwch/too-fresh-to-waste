/**
 * React Query keys for orders - one definition, so a screen that invalidates a
 * key and the hook that reads it cannot drift apart.
 *
 * All start with 'orders', so invalidating `['orders']` (logout, a socket
 * event) reaches every one of them.
 */

export const myOrdersQueryKey = ['orders', 'my-orders'] as const;

export const orderDetailQueryKey = (orderId: string) => ['orders', 'detail', orderId] as const;

/** The consumer's problem report on one order (GET /orders/:orderId/issue). */
export const orderIssueQueryKey = (orderId: string) => ['orders', 'issue', orderId] as const;
