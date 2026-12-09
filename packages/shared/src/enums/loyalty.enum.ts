/**
 * Loyalty enums — single source of truth
 * Source: apps/food-waste-backend/src/loyalty/schemas/loyalty-account.schema.ts
 */

export enum BadgeType {
  NEWCOMER = 'newcomer',
  ECO_WARRIOR = 'eco_warrior',
  FREQUENT_SAVER = 'frequent_saver',
  EARLY_BIRD = 'early_bird',
  NIGHT_OWL = 'night_owl',
  LOYAL_CUSTOMER = 'loyal_customer',
  SUPER_SAVER = 'super_saver',
  COMMUNITY_CHAMPION = 'community_champion',
  STREAK_MASTER = 'streak_master',
  REFERRAL_CHAMPION = 'referral_champion',
  BUSINESS_RECRUITER = 'business_recruiter',
  REVIEWER = 'reviewer',
}

/**
 * What a points transaction was for, stored on the row as `reasonCode` so an
 * app can show it in the reader's language. The row's `reason` stays English
 * text, for older app versions and for rows stored before codes existed (they
 * have no code: no backfill).
 *
 * The values are stored in MongoDB and read by the apps, so they are a
 * contract: add a code, never rename or reuse one. An app that does not know a
 * code shows `reason`.
 *
 * `ADMIN_ADJUSTMENT` and `DONATION_MESSAGE` carry free text a person typed in
 * `reason`; an app shows it as typed rather than translating anything.
 */
export enum PointReasonCode {
  /** A pickup was completed. Params: `bags`. */
  ORDER_PICKUP = 'ORDER_PICKUP',
  /** A delivery was handed over at the door. Params: `bags`. */
  ORDER_DELIVERY = 'ORDER_DELIVERY',
  WELCOME_BONUS = 'WELCOME_BONUS',
  /** The legacy signup referral bonus, paid when the referred user's account is created. */
  REFERRAL_BONUS = 'REFERRAL_BONUS',
  /** A referred friend bought enough bags. Params: `bags`. */
  FRIEND_REFERRAL = 'FRIEND_REFERRAL',
  /** A referred business sold enough bags. Params: `bags`. */
  BUSINESS_REFERRAL = 'BUSINESS_REFERRAL',
  /** Params: `day`, the streak day reached. */
  DAILY_LOGIN_STREAK = 'DAILY_LOGIN_STREAK',
  /** Params: `bags` bought within `days`. */
  PURCHASE_STREAK = 'PURCHASE_STREAK',
  REVIEW_SUBMITTED = 'REVIEW_SUBMITTED',
  /** Points donated with no message. */
  DONATION = 'DONATION',
  /** Points donated with a message; `reason` is that message. */
  DONATION_MESSAGE = 'DONATION_MESSAGE',
  /** Points an admin added; `reason` is what the admin typed. */
  ADMIN_ADJUSTMENT = 'ADMIN_ADJUSTMENT',
  /** A video about an order, approved by an admin or moderator. */
  SOCIAL_VIDEO = 'SOCIAL_VIDEO',
  /** A photo post about an order, approved by an admin or moderator. */
  SOCIAL_PHOTO = 'SOCIAL_PHOTO',
  /** To the referrer: a friend they invited completed their first orders. Params: `orders`. */
  FRIEND_FIRST_ORDERS = 'FRIEND_FIRST_ORDERS',
  /** To the friend: they joined with an invite and completed their first orders. Params: `orders`. */
  INVITE_FIRST_ORDERS = 'INVITE_FIRST_ORDERS',
  /** To the referrer: a shop they invited completed its first sales. Params: `orders`. */
  SHOP_FIRST_SALES = 'SHOP_FIRST_SALES',
}
