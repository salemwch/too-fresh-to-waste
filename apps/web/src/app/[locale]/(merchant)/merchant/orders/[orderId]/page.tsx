import { OrderDeepLink } from '@/components/dashboard/merchant/orders';
import { isObjectIdString } from '@/lib/object-id';

interface MerchantOrderPageProps {
  params: Promise<{ orderId: string }>;
}

/**
 * One order, opened from a new-order alert (`fcmOptions.link`): the Orders
 * page with that order's drawer open. Access is the server's (`GET /orders/:id`);
 * an order that is not found or not this shop's shows the drawer's error
 * state with a link back to Orders.
 *
 * Only an ObjectId reaches the API: the segment arrives decoded, so a `../`
 * in it would point the request at another route and render its answer as an
 * order. Anything else opens the same unavailable state, with no request.
 */
export default async function MerchantOrderPage({ params }: MerchantOrderPageProps) {
  const { orderId } = await params;
  return <OrderDeepLink orderId={isObjectIdString(orderId) ? orderId : null} />;
}
