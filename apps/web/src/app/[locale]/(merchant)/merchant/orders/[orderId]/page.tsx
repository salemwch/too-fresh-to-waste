import { OrderDeepLink } from '@/components/dashboard/merchant/orders';

interface MerchantOrderPageProps {
  params: Promise<{ orderId: string }>;
}

/**
 * One order, opened from a new-order alert (`fcmOptions.link`): the Orders
 * page with that order's drawer open. Access is the server's (`GET /orders/:id`);
 * an order that is not found or not this shop's shows the drawer's error
 * state with a link back to Orders.
 */
export default async function MerchantOrderPage({ params }: MerchantOrderPageProps) {
  const { orderId } = await params;
  return <OrderDeepLink orderId={orderId} />;
}
