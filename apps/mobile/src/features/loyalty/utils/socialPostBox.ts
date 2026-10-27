/**
 * Whether the link box is open for one bag. The one gate for every place that
 * offers points for a post about a bag (ShareBagCard, AfterPickupSheet): the
 * box opens for the latest bag only, so before it loads, for any other order,
 * and once a link is sent, there is nothing to send from that bag's page.
 */

import type { SocialPostBox } from '../services/socialPostsService';

export type OpenSocialPostBox = SocialPostBox & {
  open: true;
  order: NonNullable<SocialPostBox['order']>;
};

export function isBoxOpenFor(
  box: SocialPostBox | null | undefined,
  orderId: string,
): box is OpenSocialPostBox {
  return box?.open === true && box.order?.id === orderId;
}
