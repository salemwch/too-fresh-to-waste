/**
 * Queue identity for durable notification delivery.
 *
 * Email (Resend) and push (FCM) are third-party HTTP calls made from inside the
 * request path. Their latency and availability therefore become ours, and a
 * failure has nowhere to go: the caller's `.catch()` logs it and the
 * notification is simply lost. There is no retry, no backoff and no record that
 * a user never heard about their order.
 *
 * In a food-waste marketplace a missed pickup notification is a wasted meal and
 * a refund, so "best effort" is not good enough. Routing through Bull gives
 * retries with exponential backoff, survival across a restart, and backpressure
 * during a burst.
 */

export const NOTIFICATION_QUEUE = 'notifications';

/** The single job name this queue handles. */
export const NOTIFICATION_JOB = 'send-notification';

/**
 * Default job options.
 *
 * `attempts: 5` with exponential backoff from 2s covers roughly 2s → 4s → 8s →
 * 16s of provider trouble, which absorbs the routine blips (a slow minute at
 * Resend, an FCM rate-limit) without a human noticing.
 *
 * `removeOnComplete` / `removeOnFail` are not optional: Bull retains finished
 * jobs in Redis indefinitely by default, and this queue carries the highest
 * volume in the system. Failures are kept far longer than successes because a
 * failed notification is evidence — it is the only place that records a user
 * who should have been told something and was not.
 */
export const NOTIFICATION_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 2000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
};

/**
 * Options for a job that delivers a notice owed in MongoDB (the merchant's
 * new-review email, the season winner push), queued under a deterministic
 * `jobId` so a second enqueue while it waits, runs or backs off is a no-op.
 *
 * Retries as a notification does. Removed as soon as it finishes, either way:
 * the MongoDB record, not the job, says whether the notice went out, and a
 * kept job would hold its id, so the catch-up sweep could not queue the notice
 * again after the attempts ran out.
 */
export const OWED_NOTICE_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 2000 },
  removeOnComplete: true,
  removeOnFail: true,
};

/** The job, on the notifications queue, that runs one `notification_sends` row (`NotificationEngine.process`). */
export const ENGINE_SEND_JOB = 'engine-send';

export interface EngineSendJob {
  sendId: string;
}

/**
 * One attempt, removed either way: the row, not the job, retries (with its
 * own delays and its own record of which devices answered), and a kept job
 * would hold its id against the sweep.
 */
export const ENGINE_SEND_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
};

/** One job per row and due time: the sweep re-queuing a row whose job still waits is a no-op. Hyphens only. */
export const engineSendJobId = (sendId: string, dueAt: Date): string =>
  `engine-send-${sendId}-${dueAt.getTime()}`;

/**
 * Failures a retry cannot change. The processor completes these jobs instead
 * of throwing: retrying would reach the same answer four more times and save a
 * new notification record on each attempt.
 */
export const NotificationFailure = {
  /** The user turned this type off at its master switch. A correct outcome, not a fault. */
  BLOCKED_BY_PREFERENCES: 'Blocked by user preferences',
  /** The user turned this type off for the trigger's category only. A correct outcome, not a fault. */
  BLOCKED_BY_CATEGORY: 'Blocked by the category preference',
  /** No reachable address: unknown, deleted or anonymised user, or no email on file. */
  NO_EMAIL_RECIPIENT: 'No email address found for target',
  /** The user has no registered device. */
  NO_DEVICE_TOKENS: 'No device tokens found for target',
  /**
   * Push is not configured on this server: the Firebase Admin SDK did not come
   * up (no service account, as in development). It is set up once, at boot,
   * and never retried, so no retry inside this process can change it.
   */
  PUSH_UNAVAILABLE: 'Push notifications are not configured',
  /**
   * target.userId is not an ObjectId, or the target names neither one person
   * nor a literal address; no retry can change either.
   */
  INVALID_TARGET: 'Invalid notification target',
  /** The trigger is not a NotificationTrigger, so it has no category to check or file it under. */
  UNKNOWN_TRIGGER: 'Unknown notification trigger',
} as const;

export const PERMANENT_NOTIFICATION_FAILURES: ReadonlySet<string> = new Set(
  Object.values(NotificationFailure),
);
