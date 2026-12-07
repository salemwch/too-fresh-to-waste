/**
 * Module-level navigation ref
 * Enables navigation from outside React components (notifications, links).
 * Pattern: https://reactnavigation.org/docs/navigating-without-navigation-prop/
 */
import { NotificationTriggerName } from '@foodwaste/shared';
import { createNavigationContainerRef, CommonActions } from '@react-navigation/native';

import { Logger } from '@/utils/logger';
import { isObjectId } from '@/utils/objectId';

import type { RootNavigatorParamList } from './types';

export const navigationRef = createNavigationContainerRef<RootNavigatorParamList>();

// ─── Notification payload from FCM data field ──────────────────────────────
export interface NotificationNavData {
  trigger?: string;
  orderId?: string;
  offerId?: string;
  establishmentId?: string;
  /** An engine send (ObjectId); its open is reported by `openFromNotification`. */
  sendId?: string;
}

/**
 * Wrapper for navigationRef.dispatch(CommonActions.reset(...)).
 * The exactOptionalPropertyTypes flag causes a spurious mismatch between
 * ResetState | undefined and the dispatch overload — casting to unknown here
 * is intentional and safe; the action is well-formed at runtime.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function resetTo(routes: any[]): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  navigationRef.dispatch(CommonActions.reset({ index: 0, routes }) as any);
}

/**
 * Navigate based on an FCM notification payload.
 * Called on background-tap (onNotificationOpenedApp) and
 * killed-state-tap (getInitialNotification).
 */
export function navigateFromNotification(data: NotificationNavData): void {
  if (!navigationRef.isReady()) {
    Logger.warn('[navigationRef] Nav not ready - skipping notification navigation');
    return;
  }

  const { trigger, orderId, offerId } = data;
  Logger.debug('[navigationRef] Navigating from notification', { trigger, orderId, offerId });

  // Order-related triggers → OrderDetails (nested inside Orders tab)
  if (
    (trigger === 'order_confirmed' ||
      trigger === 'pickup_ready' ||
      trigger === 'pickup_reminder_2h') &&
    orderId
  ) {
    resetTo([
      {
        name: 'MainStack',
        state: {
          routes: [
            {
              name: 'MainTabs',
              state: {
                // Tab order: Home(0), Search(1), Favorites(2), Orders(3), Profile(4)
                index: 3,
                routes: [
                  { name: 'Home' },
                  { name: 'Search' },
                  { name: 'Favorites' },
                  {
                    name: 'Orders',
                    state: {
                      index: 1,
                      routes: [
                        { name: 'OrdersList' },
                        { name: 'OrderDetails', params: { orderId } },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ]);
    return;
  }

  // Order cancelled → OrdersList
  if (trigger === 'order_cancelled') {
    resetTo([
      {
        name: 'MainStack',
        state: {
          routes: [
            {
              name: 'MainTabs',
              state: {
                index: 3,
                routes: [
                  { name: 'Home' },
                  { name: 'Search' },
                  { name: 'Favorites' },
                  {
                    name: 'Orders',
                    state: { index: 0, routes: [{ name: 'OrdersList' }] },
                  },
                ],
              },
            },
          ],
        },
      },
    ]);
    return;
  }

  // An accepted delivery was cancelled (its store stopped trading) → the
  // driver's deliveries list. Drivers run in DriverStack, never MainStack.
  if (trigger === 'driver_order_cancelled') {
    resetTo([
      {
        name: 'DriverStack',
        state: { index: 0, routes: [{ name: 'DriverOrdersList' }] },
      },
    ]);
    return;
  }

  // A saved offer is back, or a bag at a saved shop costs less (notification
  // engine). Nothing reads NOTIFICATION_ROUTES here at run time:
  // navigateFromNotification.test.ts keeps this branch and NOTIFICATION_ROUTES
  // in step. An id that is not an ObjectId never reaches OfferDetails and lands
  // on the default route below. `from` tells OfferDetails which push opened it
  // (favorite_back shows "It went fast" when sold out).
  if (
    (trigger === NotificationTriggerName.FAVORITE_BACK ||
      trigger === NotificationTriggerName.PRICE_REDUCED) &&
    isObjectId(offerId)
  ) {
    resetTo([
      {
        name: 'MainStack',
        state: {
          routes: [
            { name: 'MainTabs' },
            { name: 'OfferDetails', params: { offerId, from: trigger } },
          ],
        },
      },
    ]);
    return;
  }

  // New offer nearby → OfferDetails if offerId present
  if (trigger === 'new_offer_nearby' && offerId) {
    resetTo([
      {
        name: 'MainStack',
        state: {
          routes: [{ name: 'MainTabs' }, { name: 'OfferDetails', params: { offerId } }],
        },
      },
    ]);
    return;
  }

  // Last-week "save more bags to qualify" reminder → the leaderboard, where the season card is
  if (trigger === 'season_qualify_reminder') {
    resetTo([
      {
        name: 'MainStack',
        state: { index: 1, routes: [{ name: 'MainTabs' }, { name: 'Leaderboard' }] },
      },
    ]);
    return;
  }

  // A moderator approved or refused a post link → My Points with the Write Review
  // sheet open, where the link box says which
  if (trigger === 'social_post_decided') {
    resetTo([
      {
        name: 'MainStack',
        state: {
          index: 1,
          routes: [{ name: 'MainTabs' }, { name: 'Loyalty', params: { openWriteReview: true } }],
        },
      },
    ]);
    return;
  }

  // Fallback → MainStack root (home tab)
  resetTo([{ name: 'MainStack' }]);
}
