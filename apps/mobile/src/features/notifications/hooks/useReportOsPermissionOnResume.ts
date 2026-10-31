import { useEffect } from 'react';
import { AppState } from 'react-native';

import { reportOsPermissionIfChanged } from '../services/osPermissionReport';

/**
 * While signed in, each return to the app re-reads the phone's notification
 * permission and re-registers the device only when it differs from what the
 * server last took. The user changes it in the phone's settings, outside the
 * app, so a resume is the first moment the app can see it.
 */
export function useReportOsPermissionOnResume(signedIn: boolean): void {
  useEffect(() => {
    if (!signedIn) return undefined;

    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void reportOsPermissionIfChanged();
    });

    return () => subscription.remove();
  }, [signedIn]);
}
