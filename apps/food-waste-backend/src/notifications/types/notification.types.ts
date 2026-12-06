export enum NotificationType {
  PUSH = 'push',
  EMAIL = 'email',
  SMS = 'sms',
  IN_APP = 'in_app',
}

export enum NotificationChannel {
  ORDER_UPDATES = 'order_updates',
  MARKETING = 'marketing',
  PICKUP_REMINDERS = 'pickup_reminders',
  SECURITY = 'security',
  OFFERS = 'offers',
  ADMIN = 'admin',
  LEADERBOARD = 'leaderboard',
  /** A driver's new delivery jobs: its own switch, so an answer about offers cannot silence them. */
  DRIVER_JOBS = 'driver_jobs',
}

export enum NotificationStatus {
  PENDING = 'pending',
  SENT = 'sent',
  DELIVERED = 'delivered',
  FAILED = 'failed',
  READ = 'read',
}

export enum NotificationPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  CRITICAL = 'critical',
}

export enum NotificationTrigger {
  NEW_OFFER_NEARBY = 'new_offer_nearby',
  ORDER_CONFIRMED = 'order_confirmed',
  PICKUP_REMINDER_2H = 'pickup_reminder_2h',
  PICKUP_READY = 'pickup_ready',
  ORDER_COMPLETED = 'order_completed',
  ORDER_CANCELLED = 'order_cancelled',
  WEEKLY_NEWSLETTER = 'weekly_newsletter',
  PERSONALIZED_PROMOTION = 'personalized_promotion',
  SECURITY_ALERT = 'security_alert',
  ESTABLISHMENT_APPROVED = 'establishment_approved',
  ESTABLISHMENT_REJECTED = 'establishment_rejected',
  ESTABLISHMENT_TRIAL_EXPIRING_SOON = 'establishment_trial_expiring_soon',
  ESTABLISHMENT_TRIAL_EXPIRED = 'establishment_trial_expired',
  /** An admin extended the trial and chose to tell the owner (TrialExpiryListener). */
  ESTABLISHMENT_TRIAL_EXTENDED = 'establishment_trial_extended',
  /** A paid period ended and the store stopped trading (TrialExpiryListener). */
  ESTABLISHMENT_SUBSCRIPTION_EXPIRED = 'establishment_subscription_expired',
  /** 20 minutes before a Surprise Bag that asks every day goes on sale: publish it? (DailyBagAlertsService) */
  DAILY_BAG_PUBLISH_PROMPT = 'daily_bag_publish_prompt',
  /** 15 minutes before an automatic Surprise Bag goes on sale by itself (DailyBagAlertsService). */
  DAILY_BAG_AUTO_NOTICE = 'daily_bag_auto_notice',
  /** A new order the shop can prepare, to its owner and location managers (MerchantOrderAlertService). */
  MERCHANT_NEW_ORDER = 'merchant_new_order',
  ESTABLISHMENT_STATUS_CHANGED = 'establishment_status_changed',
  USER_STATUS_ACTIVE = 'user_status_active',
  USER_STATUS_PENDING = 'user_status_pending',
  USER_STATUS_SUSPENDED = 'user_status_suspended',
  USER_STATUS_BLOCKED = 'user_status_blocked',
  USER_STATUS_SUSPENDED_CRITICAL = 'user_status_suspended_critical',
  USER_STATUS_BLOCKED_CRITICAL = 'user_status_blocked_critical',
  ADMIN_BROADCAST = 'admin_broadcast',
  NEW_REVIEW = 'new_review',
  PRIZE_CLAIMED = 'prize_claimed',
  LEADERBOARD_UNDER_ATTACK = 'leaderboard_under_attack',
  LEADERBOARD_DETHRONED = 'leaderboard_dethroned',
  /** A closed season's prize winner: "you won", sent once per winner (SeasonWinnerNotifier). */
  SEASON_PRIZE_WON = 'season_prize_won',
  /** A week before a season ends: save the bags still missing to qualify (SeasonQualifyReminderService). */
  SEASON_QUALIFY_REMINDER = 'season_qualify_reminder',
  /** An admin or moderator approved or refused a customer's social post link (SocialPostsService). */
  SOCIAL_POST_DECIDED = 'social_post_decided',
  /** A saved offer can be ordered again (notification engine, `favorite_back`). */
  FAVORITE_BACK = 'favorite_back',
  /** The price of a bag at a shop the person saved was reduced (notification engine, `price_reduced`). */
  PRICE_REDUCED = 'price_reduced',

  // Delivery — driver-facing
  DRIVER_NEW_ORDER_NEARBY = 'driver_new_order_nearby',
  /** An order the driver had accepted was cancelled because its store stopped trading (StoreStopService). */
  DRIVER_ORDER_CANCELLED = 'driver_order_cancelled',

  // Delivery — customer-facing
  ORDER_DRIVER_ASSIGNED = 'order_driver_assigned',
  ORDER_PICKED_UP_BY_DRIVER = 'order_picked_up_by_driver',
  ORDER_DELIVERED = 'order_delivered',
}

export interface NotificationPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  image?: string;
  sound?: string;
  badge?: number;
  /**
   * Where a browser opens the notice (its `webpush.fcmOptions.link`, an
   * absolute https URL). Phones never get it: the app opens a notice from
   * `data` (trigger and ids), and no app registers an APNs category.
   */
  clickAction?: string;
  /**
   * The notice's tag on every device: a later notice with the same tag
   * replaces this one instead of stacking. A browser reads it as its
   * notification tag (this first, then `PushDispatchOptions.tag`); a phone as
   * Android's `notification.tag` and the APNs `apns-collapse-id` (the
   * caller's `PushDispatchOptions.tag` first, then this). Absent from both:
   * no tag, and each notice stacks.
   */
  tag?: string;
  /**
   * An alert someone must act on now (a new order, a bag to publish): a
   * browser keeps it on screen, vibrates strongly and delivers it at once.
   * Phones' messages are unchanged.
   */
  urgent?: boolean;
}

export interface NotificationTarget {
  userId?: string | undefined;
  /**
   * A literal address, for mail that goes to configured staff addresses
   * (ADMIN_NOTIFICATION_EMAILS) rather than to a user. User mail is addressed
   * by `userId`, so the address always comes from the account.
   */
  email?: string | undefined;
  /** Several users: `recipientRequestsOf` turns them into one send each before any send. */
  userIds?: string[] | undefined;
  establishmentId?: string | undefined;
}

export interface NotificationSchedule {
  sendAt?: Date;
  timezone?: string;
  recurring?: {
    frequency: 'daily' | 'weekly' | 'monthly';
    endDate?: Date;
  };
}
