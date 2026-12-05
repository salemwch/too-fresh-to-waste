import { UserRole } from '@foodwaste/shared';

import { isObjectIdString } from '@/lib/object-id';
import type { InboxNotification } from '@/services/notifications.service';

/** The alerts about today's Surprise Bags: the ask before sale time and the automatic notice. */
const TODAY_BAGS_TRIGGERS: ReadonlySet<InboxNotification['trigger']> = new Set([
  'daily_bag_publish_prompt',
  'daily_bag_auto_notice',
]);

/** The roles the merchant shell lets in: the targets below are their pages. */
const SHOP_ROLES: ReadonlySet<string> = new Set([UserRole.MERCHANT, UserRole.LOCATION_MANAGER]);

/** A shop's staff: their pages are the merchant shell's. */
function isShopRole(role: string | undefined): boolean {
  return role !== undefined && SHOP_ROLES.has(role);
}

/**
 * The roles something is sent to, so the bell shows for them only. Nothing
 * reaches an administrator's or a moderator's inbox yet: a bell there would
 * do nothing. Once it does, add the role here (and its targets below).
 */
const INBOX_ROLES: ReadonlySet<string> = SHOP_ROLES;

export function hasNotificationInbox(role: string | undefined): boolean {
  return role !== undefined && INBOX_ROLES.has(role);
}

/** Today's bags card on the dashboard (`today-bags-card.tsx`, its title's id). */
export const TODAY_BAGS_HREF = '/merchant/dashboard#today-bags-title';
export const ORDERS_HREF = '/merchant/orders';

/**
 * Where tapping a notification takes the reader: for a shop, today's bags for
 * a daily bag alert, that order for one about an order (its `data.orderId`,
 * the same page the browser alert opens), and nowhere for the rest, which only say something. The bell also sits in
 * the admin header, where the shop's pages are not the reader's: nowhere.
 */
export function notificationHref(
  notification: Pick<InboxNotification, 'trigger' | 'data'>,
  role: string | undefined,
): string | null {
  if (!isShopRole(role)) return null;
  if (TODAY_BAGS_TRIGGERS.has(notification.trigger)) return TODAY_BAGS_HREF;
  const orderId = notification.data?.['orderId'];
  if (typeof orderId === 'string' && isObjectIdString(orderId)) return `${ORDERS_HREF}/${orderId}`;
  return null;
}
