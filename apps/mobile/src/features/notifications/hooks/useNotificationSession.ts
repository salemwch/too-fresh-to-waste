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

/**
 * The device's push registration follows the sign-in:
 *
 * - Signed in: register this device with the phone's permission as it is.
 *   Each return to the app reports again when the permission changed.
 * - Signed out or session expired: unlink the device and delete its FCM token,
 *   when this launch signed in and no sign-out path has done it already (each
 *   one does, before it clears the credentials: unlinkDeviceForSignOut). This
 *   covers a session that ended another way.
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
    } else if (
      flowState === AuthFlowState.UNAUTHENTICATED ||
      flowState === AuthFlowState.SESSION_EXPIRED
    ) {
      void loadService().unregisterIfSignedIn();
    }
  }, [flowState]);

  useReportOsPermissionOnResume(flowState === AuthFlowState.AUTHENTICATED);
}
