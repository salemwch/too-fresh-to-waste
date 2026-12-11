/**
 * Lock names and TTLs for every scheduled job.
 *
 * Centralised for two reasons:
 *
 * 1. **The name is the lock.** Two replicas only mutually exclude when they use
 *    the identical string. A typo in one file silently disables the lock for
 *    that job, and nothing fails visibly — the job just starts running twice.
 *    Constants make that impossible.
 * 2. **The TTL is a safety property**, not a tuning knob. It must exceed the
 *    job's worst-case runtime, or a second replica starts while the first is
 *    still working. Keeping them in one table makes them reviewable together.
 *
 * Naming convention: `<module>.<job>`.
 */

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

/**
 * Lock TTLs.
 *
 * Chosen as a generous multiple of observed runtime, and always shorter than
 * the interval between runs where possible — a TTL longer than the schedule
 * means a crashed holder blocks the following tick too.
 */
export const CronLockTtl = {
  /** Sub-second sweeps over a small, indexed working set. */
  QUICK: 2 * MINUTE_MS,

  /** Batch updates over a full collection. */
  STANDARD: 5 * MINUTE_MS,

  /** Aggregations, analytics rollups, archival moves. */
  HEAVY: 15 * MINUTE_MS,

  /**
   * Payout batches. Deliberately the longest: the job walks merchants
   * sequentially and makes an external banking call per merchant, so its
   * runtime scales with merchant count and with a third party's latency.
   * Running this twice pays merchants twice.
   */
  PAYOUT: 30 * MINUTE_MS,
} as const;

/** Stable lock identifiers. Never change one without meaning to. */
export const CronLockName = {
  // ── Money ────────────────────────────────────────────────────────────────
  WEEKLY_PAYOUTS: 'payments.weekly-payouts',
  RETRY_FAILED_PAYOUTS: 'payments.retry-failed-payouts',
  PAYMENT_EXPIRY: 'payments.expire-stale-payments',
  PAYMENT_RECONCILIATION: 'payments.reconciliation',

  // ── Orders & offers ──────────────────────────────────────────────────────
  ORDER_EXPIRY: 'orders.expire-orders',
  OFFER_AUTO_FEATURE: 'offers.auto-feature',
  OFFER_EXPIRY: 'offers.expire-offers',

  // ── Inventory ────────────────────────────────────────────────────────────
  INVENTORY_HOURLY: 'inventory.hourly-check',
  INVENTORY_DAILY: 'inventory.daily-reconciliation',

  // ── Reviews ──────────────────────────────────────────────────────────────
  REVIEW_CLEANUP: 'reviews.cleanup',

  // ── Moderation ───────────────────────────────────────────────────────────
  MODERATION_HOURLY: 'moderation.hourly',
  MODERATION_DAILY: 'moderation.daily',
  MODERATION_REPORT_CLEANUP: 'moderation.report-cleanup',

  // ── Donations ────────────────────────────────────────────────────────────
  DONATIONS_DAILY: 'donations.daily',
  DONATIONS_MONTHLY: 'donations.monthly',
  // A gift whose choice of goal passed its 24 hours: allocated AUTO
  DONATION_CHOICE_SWEEP: 'donations.choice-sweep',

  // ── Voting ───────────────────────────────────────────────────────────────
  VOTING_CYCLE_TRANSITION: 'voting.cycle-transition',
  VOTING_TALLY: 'voting.tally',
  VOTING_CLEANUP: 'voting.cleanup',

  // ── Engagement ───────────────────────────────────────────────────────────
  STREAK_ROLLOVER: 'sustainability.streak-rollover',
  GAMIFICATION_DAILY: 'loyalty.gamification-daily',

  // ── Housekeeping ─────────────────────────────────────────────────────────
  ARCHIVE_DAILY: 'archive.daily',
  CLOSED_ACCOUNT_ANONYMIZATION: 'users.closed-account-anonymization',
  AUTH_CLEANUP: 'auth.cleanup',
  TRIAL_EXPIRY: 'admin.trial-expiry',
  // Durable deadlines: catch up what a lost delayed job missed
  DELIVERY_TIMEOUT_SWEEP: 'drivers.delivery-timeout-sweep',
  PICKUP_REMINDER_SWEEP: 'orders.pickup-reminder-sweep',
  STORE_STOP_SWEEP: 'admin.store-stop-sweep',
  ESTABLISHMENT_REACTIVATION: 'admin.establishment-reactivation',
  SUPPORT_EMAIL_SWEEP: 'order-issues.support-email-sweep',
  PRIVATE_UPLOAD_SWEEP: 'order-issues.private-upload-sweep',
  PRIZE_IMAGE_SWEEP: 'voting.prize-image-sweep',
  REVIEW_OWNER_NOTICE_SWEEP: 'reviews.owner-notice-sweep',
  SEASON_WINNER_NOTICE_SWEEP: 'voting.winner-notice-sweep',
  SEASON_LIVE_WINNERS: 'voting.live-winners',
  SEASON_QUALIFY_REMINDER: 'voting.qualify-reminder',
  LOYALTY_ORDER_COMPLETION_SWEEP: 'loyalty.order-completion-sweep',
  LOYALTY_OWED_ORDER_SWEEP: 'loyalty.owed-order-points-sweep',
  NOTIFICATION_ENGINE_SWEEP: 'notifications.engine-sweep',
  FAVORITE_BACK_COMEBACKS: 'notifications.favorite-back-comebacks',
  // Surprise Bags: alerts before the sale time, automatic publication at it
  DAILY_BAGS_SWEEP: 'availability.daily-bags-sweep',
  // A shop held while its owner's account is not ACTIVE: the catch-up
  OWNER_HOLD_SWEEP: 'availability.owner-hold-sweep',
  // Surprise Bags with dynamic pricing: the next price level when behind pace
  DYNAMIC_PRICING_SWEEP: 'availability.dynamic-pricing-sweep',
} as const;

export type CronLockNameValue = (typeof CronLockName)[keyof typeof CronLockName];
