import { useEffect } from 'react';

import { AuthFlowState } from '@/features/auth/types';

import { useReportOsPermissionOnResume } from './useReportOsPermissionOnResume';

/** Lazy, as App keeps Firebase messaging off its first render (see osPermissionReport). */
function loadService(): (typeof import('@/services/NotificationService'))['notificationService'] {
  const { notificationService } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, see above
    require('@/services/NotificationService') as typeof import('@/services/NotificationService');
  return notificationService;
}

/** No session: the phone must hold no token an account's pushes reach. */
const SIGNED_OUT: ReadonlySet<AuthFlowState> = new Set([
  AuthFlowState.UNAUTHENTICATED,
  AuthFlowState.SESSION_EXPIRED,
  AuthFlowState.ACCOUNT_SUSPENDED,
]);

/**
 * The device's push registration follows the sign-in:
 *
 * - Signed in: register this device with the phone's permission as it is.
 *   Each return to the app reports again when the permission changed.
 * - Signed out (logged out, session expired, account suspended), whatever
 *   ended the session and in whichever launch: make sure the phone holds no
 *   registered FCM token (cleanUpSignedOutDevice). That covers a session
 *   ended with no sign-out path (a suspension, a role the app no longer
 *   allows), a cold start that dropped the stored session, and a sign-out
 *   whose local token delete never succeeded (offline, or the app killed).
 * - Starting up or part-way through a sign-in (verification, MFA, password
 *   steps): nothing.
 *
 * The permission is never asked here (owner decision, spec open question 35):
 * Android's dialog only follows a user's action on a screen that says why
 * (NotificationAccessCard after an order or on the driver's jobs, the
 * saved-offer sheet and Settings row). A dialog at sign-in came before the
 * user had a reason to accept, and Android 13+ gives it at most twice.
 */
export function useNotificationSession(flowState: AuthFlowState): void {
  useEffect(() => {
    if (flowState === AuthFlowState.AUTHENTICATED) {
      void loadService().registerDevice();
    } else if (SIGNED_OUT.has(flowState)) {
      void loadService().cleanUpSignedOutDevice();
    }
  }, [flowState]);

  useReportOsPermissionOnResume(flowState === AuthFlowState.AUTHENTICATED);
}
