/**
 * Where a tapped push opens, by its trigger. The backend's notification
 * engine names these triggers; the app's tap handler
 * (`navigateFromNotification`) handles each one in code, and its test walks
 * this list, so a trigger here without a handler fails the app's
 * navigateFromNotification test; one the backend lacks fails the backend's
 * notification-routes spec.
 */
export const NotificationTriggerName = {
  FAVORITE_BACK: 'favorite_back',
  /** The price of a bag at a shop the person saved was reduced (dynamic pricing). */
  PRICE_REDUCED: 'price_reduced',
} as const;

export const NOTIFICATION_ROUTES = {
  favorite_back: { screen: 'OfferDetails', params: ['offerId'] },
  price_reduced: { screen: 'OfferDetails', params: ['offerId'] },
} as const satisfies Record<string, { screen: string; params: readonly string[] }>;

export type NotificationRouteTrigger = keyof typeof NOTIFICATION_ROUTES;
