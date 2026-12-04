import type { InboxNotification } from '@/services/notifications.service';

/** The alerts about today's Surprise Bags: the ask before sale time and the automatic notice. */
const TODAY_BAGS_TRIGGERS: ReadonlySet<InboxNotification['trigger']> = new Set([
  'daily_bag_publish_prompt',
  'daily_bag_auto_notice',
]);

/** Today's bags card on the dashboard (`today-bags-card.tsx`, its title's id). */
export const TODAY_BAGS_HREF = '/merchant/dashboard#today-bags-title';
export const ORDERS_HREF = '/merchant/orders';

/**
 * Where tapping a notification takes the merchant: today's bags for a daily
 * bag alert, the orders for one about an order (its `data.orderId`), and
 * nowhere for the rest, which only say something.
 */
export function notificationHref(
  notification: Pick<InboxNotification, 'trigger' | 'data'>,
): string | null {
  if (TODAY_BAGS_TRIGGERS.has(notification.trigger)) return TODAY_BAGS_HREF;
  const orderId = notification.data?.['orderId'];
  if (typeof orderId === 'string' && orderId !== '') return ORDERS_HREF;
  return null;
}
