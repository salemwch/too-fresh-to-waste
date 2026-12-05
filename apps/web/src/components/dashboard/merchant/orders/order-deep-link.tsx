'use client';

import { useCallback } from 'react';

import { useRouter } from '@/i18n/routing';

import { OrdersPage } from './orders-page';

/**
 * `/merchant/orders/<orderId>`: the Orders page with that order open. Closing
 * it puts the address back on the list (replace, not push), so a reload or
 * Back does not open the order again.
 */
export function OrderDeepLink({ orderId }: { orderId: string }) {
  const router = useRouter();
  const backToList = useCallback(() => router.replace('/merchant/orders'), [router]);
  return <OrdersPage initialOrderId={orderId} onInitialOrderClosed={backToList} />;
}
