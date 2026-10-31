import { TimezoneUtil } from '../../../common/utils/timezone.util';
import { DEVICE_PLATFORMS, type DeviceDispatchResult } from '../../utils/push-device-result.util';
import { FACTS_REASONS } from '../messages/favorite-back/favorite-back.facts';
import { RECIPIENT_REASONS } from '../messages/favorite-back/favorite-back-recipient.check';

/** The send state machine (spec "Send state machine (`notification_sends`)"). */
export const SEND_STATUSES = [
  'planned',
  'processing',
  'held',
  'dispatching',
  'retry_wait',
  'sent',
  'unknown',
  'skipped',
  'failed',
] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];

/** What a worker may claim once `nextAttemptAt` has passed; for `processing`, that is its lease ending. */
export const CLAIMABLE_STATUSES: readonly SendStatus[] = [
  'planned',
  'held',
  'retry_wait',
  'processing',
];
export const TERMINAL_SEND_STATUSES: readonly SendStatus[] = [
  'sent',
  'unknown',
  'skipped',
  'failed',
];
/** These give the send key back: a later comeback or wave may tell that person the same day. */
export const KEY_RELEASING_STATUSES: readonly SendStatus[] = ['skipped', 'failed'];

const SKIP_REASONS = [
  'type_disabled',
  ...FACTS_REASONS,
  'pickup_ending',
  ...RECIPIENT_REASONS,
  'no_consent',
  'push_disabled',
  'category_off',
  'os_denied',
  'channel_off',
  'invalid_copy',
  'cap_reached',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

const FAIL_REASONS = ['no_device', 'rejected', 'transient_exhausted', 'claims_exhausted'] as const;
export type FailReason = (typeof FAIL_REASONS)[number];

/** FCM may have shown it: never sent again. */
const UNKNOWN_REASONS = ['ambiguous', 'lease_expired'] as const;
export type UnknownReason = (typeof UNKNOWN_REASONS)[number];

export const SEND_REASONS = [...SKIP_REASONS, ...FAIL_REASONS, ...UNKNOWN_REASONS] as const;
export type SendReason = (typeof SEND_REASONS)[number];

/** A claim's lease: the checks are a handful of reads. */
export const SEND_LEASE_MS = 60_000;
/** A dispatch's lease: past it, a row still `dispatching` is `unknown`. */
export const DISPATCH_LEASE_MS = 5 * 60_000;
/**
 * How long a dispatch waits for each device's FCM answer; a device still
 * silent then counts as `ambiguous` (it may have shown it). With the claim's
 * own lease before it, this leaves the result write minutes inside
 * DISPATCH_LEASE_MS, so a slow FCM cannot make the sweep end a row whose
 * worker is alive.
 */
export const DISPATCH_TIMEOUT_MS = 60_000;
/** The wait after the first and the second all-transient dispatch. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 5 * 60_000];
export const MAX_DISPATCHES = RETRY_DELAYS_MS.length + 1;
/**
 * A row claimed more than this many times in all is given up
 * (`failed: claims_exhausted`). `attempt` counts every claim and is never
 * reset: quiet-hours releases and retries count as well as crashed workers.
 */
export const MAX_CLAIMS = 10;
/** Rows the sweep reads per page; a tick pages on until every due row is queued or SWEEP_BUDGET_MS is spent. */
export const SWEEP_BATCH = 200;
/**
 * A tick's time for re-queuing, well inside its cron lock (CronLockTtl.QUICK,
 * 2 minutes): past it the tick stops after the page in hand, and the next
 * tick goes on from the oldest due row.
 */
export const SWEEP_BUDGET_MS = 60_000;
/** FCM error text kept per device. */
export const ERROR_TEXT_MAX = 500;

/** A device's platform as its state recorded it; `unknown` when the device has no state (registered before 1B). */
export const SEND_DEVICE_PLATFORMS = [...DEVICE_PLATFORMS, 'unknown'] as const;
export type SendDevicePlatform = (typeof SEND_DEVICE_PLATFORMS)[number];

/** One device's answer to one dispatch, by token hash. `DeviceDispatchResult` is unchanged: the engine adds the platform. */
export interface SendDeviceRecord extends DeviceDispatchResult {
  platform: SendDevicePlatform;
  /** The dispatch it answered: 1, 2 or 3. */
  attempt: number;
}

export type DispatchVerdict = 'sent' | 'transient' | 'ambiguous' | 'no_device' | 'rejected';

/**
 * What one dispatch's answers make of the send, in the spec's order: any
 * device accepted, else any "not now", else any that may have been shown,
 * else none to send to, else every one refused.
 */
export function dispatchVerdictOf(
  devices: readonly Pick<DeviceDispatchResult, 'result'>[],
): DispatchVerdict {
  if (devices.some(device => device.result === 'accepted')) {
    return 'sent';
  }
  if (devices.some(device => device.result === 'transient')) {
    return 'transient';
  }
  if (devices.some(device => device.result === 'ambiguous')) {
    return 'ambiguous';
  }
  return devices.length === 0 ? 'no_device' : 'rejected';
}

/**
 * Whether any of these answers may have put the push on screen. Once true for
 * a send it stays true (`mayHaveShown` on the row): such a send never ends
 * `skipped` or `failed`, which would give the key back and let the same day
 * tell that device again; it ends `unknown: ambiguous` instead.
 */
export function mayHaveShownBy(devices: readonly Pick<DeviceDispatchResult, 'result'>[]): boolean {
  return devices.some(device => device.result === 'ambiguous');
}

export function tunisDayOf(instant: Date): string {
  const day = TimezoneUtil.getCalendarDay(instant);
  if (day === null) {
    throw new Error('An invalid instant has no Tunis day');
  }
  return day;
}

/** One message per person, offer and Tunis day. */
export function sendKeyOf(type: string, userId: string, offerId: string, dueAt: Date): string {
  return `${type}:${userId}:${offerId}:${tunisDayOf(dueAt)}`;
}
