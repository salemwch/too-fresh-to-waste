import { Logger } from '@/utils/logger';
import { withTimeout } from '@/utils/withTimeout';

/**
 * How long a sign-out waits for the phone to be unlinked from the account.
 * Also the DELETE's own timeout, so the work behind it ends soon after.
 */
export const SIGN_OUT_UNLINK_BUDGET_MS = 3_000;

/** No caller cancels the wait: the budget alone ends it. */
const NEVER_CANCELLED = new AbortController().signal;

/**
 * Every sign-out path calls this before it clears the credentials: the
 * DELETE /notifications/device-token needs the access token, and the FCM
 * token is deleted on the phone after it (NotificationService.unregisterDevice),
 * so no push reaches a signed-out phone whatever the server still holds.
 *
 * Bounded by SIGN_OUT_UNLINK_BUDGET_MS and never throws: a slow network or a
 * failed step is logged, and the sign-out goes on. The work keeps running in
 * the background after the budget, with the access token it already read.
 *
 * NotificationService is required here, not imported: it brings Firebase
 * messaging, which the API client and the session middleware (both loaded at
 * startup) must not pull into the first render. A `require`, as App does, so
 * Jest runs it with its mocks.
 */
export async function unlinkDeviceForSignOut(): Promise<void> {
  try {
    const { notificationService } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, see above
      require('@/services/NotificationService') as typeof import('@/services/NotificationService');
    await withTimeout(
      notificationService.unregisterDevice(),
      SIGN_OUT_UNLINK_BUDGET_MS,
      NEVER_CANCELLED,
      'Device unlink at sign-out',
    );
  } catch (error) {
    Logger.warn('[notifications] Device unlink at sign-out did not finish', {}, error as Error);
  }
}
