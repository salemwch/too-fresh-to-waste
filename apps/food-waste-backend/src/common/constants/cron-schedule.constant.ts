/**
 * Every cron job that runs hourly or more often, each on its own second.
 *
 * They all used to fire at second 0: on the hour about a dozen jobs started in
 * the same instant. On a fractional CPU quota (Render free: 0.15 CPU, i.e.
 * 15 ms of CPU per 100 ms) the burst exhausts the quota and the process is
 * frozen until the next period, so any request arriving with it waited too:
 * 1.3-3 s database spans in steps of 100 ms (.claude/work/backend-cpu-bursts.md).
 * Spread out, each job's small burst no longer stacks on the others.
 *
 * Every job is a catch-up sweep over MongoDB state (deadlines live in the
 * database; the schedule only makes them punctual), so which second or minute
 * it runs on changes no outcome. Six-field expressions (`second minute hour
 * day month weekday`), except where noted.
 *
 * Adding a frequent job: give it a slot here. `cron-schedule.spec.ts` fails if
 * two of these fire within 5 seconds of each other, or if a `@Cron` that runs
 * hourly or more often does not come from this table.
 */
export const CronSchedule = {
  /** Every minute at :05. */
  VOTING_BALLOT_CLOSE: '5 * * * * *',
  /**
   * Every 5 minutes from minute 1, at :55 (production ran it every 5 minutes
   * through AUTO_FEATURE_CRON_SCHEDULE). That variable still overrides it, and
   * an override bypasses this table: leave it unset.
   */
  OFFER_AUTO_FEATURE: '55 1-59/5 * * * *',
  /** Every 2 minutes (even minutes) at :20. */
  PAYMENT_EXPIRY: '20 */2 * * * *',
  /**
   * Every 5 minutes from minute 3, at second 0. Five fields on purpose: the
   * same value is the Sentry cron monitor's crontab, which has no seconds.
   */
  PAYMENT_RECONCILIATION: '3-59/5 * * * *',
  /** Every 5 minutes from minute 0, at :15. */
  DELIVERY_TIMEOUT_SWEEP: '15 0-59/5 * * * *',
  /** Every 5 minutes from minute 1, at :25. */
  PICKUP_REMINDER_SWEEP: '25 1-59/5 * * * *',
  /** Every 5 minutes from minute 2, at :45. */
  ESTABLISHMENT_REACTIVATION: '45 2-59/5 * * * *',
  /** Every 5 minutes from minute 2, at :10. */
  SUPPORT_EMAIL_SWEEP: '10 2-59/5 * * * *',
  /**
   * Every 5 minutes from minute 0, at :10 (moved from :35 on 2026-12-03, so
   * that second is free in every minute for DAILY_BAGS_SWEEP).
   */
  REVIEW_OWNER_NOTICE_SWEEP: '10 0-59/5 * * * *',
  /** Every 5 minutes from minute 3, at :50. */
  SEASON_WINNER_NOTICE_SWEEP: '50 3-59/5 * * * *',
  /** Every 5 minutes from minute 1, at :40. */
  SEASON_LIVE_WINNERS: '40 1-59/5 * * * *',
  /** Every 5 minutes from minute 0, at :45. */
  LOYALTY_ORDER_COMPLETION_SWEEP: '45 0-59/5 * * * *',
  /** Every 5 minutes from minute 3, at :25. */
  OFFER_EXPIRY: '25 3-59/5 * * * *',
  /** Every 5 minutes from minute 4, at :45. */
  VOTING_COMMUNITY_GOAL: '45 4-59/5 * * * *',
  /** Every 5 minutes from minute 4, at :55. */
  VOTING_SNAPSHOT_RETRY: '55 4-59/5 * * * *',
  /**
   * Every 5 minutes from minute 4, at :10 (5 s after VOTING_BALLOT_CLOSE's
   * :05). The notification engine's catch-up: rows whose job was lost.
   */
  NOTIFICATION_ENGINE_SWEEP: '10 4-59/5 * * * *',
  /**
   * Every minute at :30, the only second no job uses (5 s from :25 and :35).
   * Favourite-back comebacks: committed stamps become episodes, then due
   * episodes plan their next wave (plan 1C).
   */
  FAVORITE_BACK_COMEBACKS: '30 * * * * *',
  /**
   * Every minute at :35, 5 s from FAVORITE_BACK_COMEBACKS' :30 and from the
   * :40 jobs. Surprise Bags: the alert 20 minutes and the notice 15 minutes
   * before a bag goes on sale (a time chosen to the minute), and the
   * automatic publication at that time.
   */
  DAILY_BAGS_SWEEP: '35 * * * * *',
  /**
   * Every 5 minutes from minute 2, at :15 (that second is free in those
   * minutes; every second 5 s clear of the every-minute jobs is taken in some
   * minute, so it cannot run every minute). Surprise Bags with dynamic
   * pricing: each fifth of the sale window is judged at most 5 minutes late.
   */
  DYNAMIC_PRICING_SWEEP: '15 2-59/5 * * * *',
  /**
   * Every 5 minutes from minute 0, at :50 (5 s after LOYALTY_ORDER_COMPLETION_SWEEP's
   * :45). Donations: gifts whose 24-hour choice of goal has passed are
   * allocated by the sequence rule.
   */
  DONATION_CHOICE_SWEEP: '50 0-59/5 * * * *',
  /** Every 10 minutes from minute 7, at :50. */
  ORDER_EXPIRY: '50 7-59/10 * * * *',
  /** Every 10 minutes from minute 6, at :15 (store stops: trial / paid period ends, unsettled stops). */
  STORE_STOP_SWEEP: '15 6-59/10 * * * *',
  /**
   * Every 10 minutes from minute 9, at :20 (10 s from that minute's :10 and
   * :30). Owner holds: each shop brought in line with its owner's account
   * when the event that should have done it was lost.
   */
  OWNER_HOLD_SWEEP: '20 9-59/10 * * * *',
  /** Hourly at :17:40. */
  INVENTORY_HOURLY: '40 17 * * * *',
  /** Hourly at :37:40. */
  MODERATION_HOURLY: '40 37 * * * *',
  /** Hourly at :43:40. */
  PRIVATE_UPLOAD_SWEEP: '40 43 * * * *',
  /** Hourly at :53:40 (moved from :53:35 on 2026-12-03, for DAILY_BAGS_SWEEP). */
  LOYALTY_OWED_ORDER_SWEEP: '40 53 * * * *',
  /** Hourly at :27:20. */
  SEASON_QUALIFY_REMINDER: '20 27 * * * *',
  /**
   * Daily at 04:23:40 UTC (10 s from SEASON_WINNER_NOTICE_SWEEP's :50 and 15 s
   * from OFFER_EXPIRY's :25 that minute): unused prize pictures deleted.
   */
  PRIZE_IMAGE_SWEEP: '40 23 4 * * *',
} as const;

export type CronScheduleName = keyof typeof CronSchedule;
