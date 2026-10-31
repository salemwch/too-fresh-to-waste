import { Logger } from '@/utils/logger';

/**
 * Every sign-out path calls this first, before it clears anything, and never
 * waits for the phone: it hands over the access token it already holds (or
 * null when the server has refused it), then clears the credentials, cancels
 * its requests and resets state exactly as it did before the unlink existed,
 * and calls the returned `start` last (in a `finally`). The unlink
 * (NotificationService.signOutDevice: DELETE /notifications/device-token
 * with that token, then the FCM token deleted on the phone) runs in the
 * background after `start`, with what it took here. It never reads the
 * Keychain later, so a sign-in that completes while it runs is never touched.
 *
 * Never throws, and nothing it starts can reject unhandled.
 *
 * NotificationService is required here, not imported: it brings Firebase
 * messaging, which the API client and the session middleware (both loaded at
 * startup) must not pull into the first render. A `require`, as App does, so
 * Jest runs it with its mocks.
 */
export function beginDeviceSignOut(accessToken: string | null): () => void {
  let start: () => void = () => undefined;
  const ready = new Promise<void>(resolve => {
    start = resolve;
  });
  try {
    const { notificationService } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, see above
      require('@/services/NotificationService') as typeof import('@/services/NotificationService');
    notificationService.signOutDevice(accessToken, ready).catch((error: unknown) => {
      Logger.warn('[notifications] Device unlink at sign-out failed', {}, error as Error);
    });
  } catch (error) {
    Logger.warn('[notifications] Device unlink at sign-out did not start', {}, error as Error);
  }
  return start;
}
