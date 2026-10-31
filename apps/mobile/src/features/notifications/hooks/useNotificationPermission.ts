import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import {
  readNotificationPermission,
  type NotificationPermission,
} from '../services/notificationPermission';

/**
 * The phone's notification permission for a screen that shows it, read when
 * the screen gains focus and when the app comes back (the user changes it in
 * the phone's settings, outside the app). Null while disabled, before the
 * first read lands, or when the read fails: callers then show nothing.
 */
export function useNotificationPermission(enabled: boolean): NotificationPermission | null {
  const [permission, setPermission] = useState<NotificationPermission | null>(null);

  const refresh = useCallback(() => {
    let live = true;
    void readNotificationPermission().then(next => {
      if (live) setPermission(next);
    });
    return () => {
      live = false;
    };
  }, []);

  useFocusEffect(useCallback(() => (enabled ? refresh() : undefined), [enabled, refresh]));

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelLast: (() => void) | undefined;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      cancelLast?.();
      cancelLast = refresh();
    });
    return () => {
      cancelLast?.();
      subscription.remove();
    };
  }, [enabled, refresh]);

  return enabled ? permission : null;
}
