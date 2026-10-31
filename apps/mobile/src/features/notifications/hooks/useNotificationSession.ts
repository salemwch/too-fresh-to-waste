import { useEffect, useRef } from 'react';

import { AuthFlowState } from '@/features/auth/types';
import { Logger } from '@/utils/logger';

import { reportOsPermissionIfChanged } from '../services/osPermissionReport';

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
 * - Signed in: register this device with the phone's permission, then ask for
 *   the permission once per launch (only when Android can still show its
 *   dialog) and report the answer. The report queues behind the registration,
 *   so the server ends with the answer, not the value read while the dialog
 *   was up. Each return to the app reports again when the permission changed.
 * - Signed out or session expired: unregister, after any write in flight.
 *
 * The ask waits for sign-in on purpose: a fresh install used to show the
 * dialog before the user had seen what the app does, and Android 13+ gives
 * that dialog at most twice. Notifications here are order updates and pickup
 * reminders, which only exist for an account. The once-per-launch guard
 * matters because flowState reaches AUTHENTICATED again on token refresh and
 * rehydration.
 */
export function useNotificationSession(flowState: AuthFlowState): void {
  const askedRef = useRef(false);

  useEffect(() => {
    if (flowState === AuthFlowState.AUTHENTICATED) {
      const service = loadService();
      void service.registerDevice();

      if (askedRef.current) return;
      askedRef.current = true;
      void service.ensurePermission().then(granted => {
        Logger.info('[notifications] Permission resolved after sign-in', { granted });
        return reportOsPermissionIfChanged();
      });
    } else if (
      flowState === AuthFlowState.UNAUTHENTICATED ||
      flowState === AuthFlowState.SESSION_EXPIRED
    ) {
      void loadService().unregisterDevice();
    }
  }, [flowState]);

  useReportOsPermissionOnResume(flowState === AuthFlowState.AUTHENTICATED);
}
