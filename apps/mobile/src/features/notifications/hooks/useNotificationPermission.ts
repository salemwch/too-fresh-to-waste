import { NavigationContext, useFocusEffect } from '@react-navigation/native';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  readNotificationPermission,
  type NotificationPermission,
} from '../services/notificationPermission';

interface NotificationPermissionView {
  /** null while disabled, before the first read lands, or when the read fails: show nothing. */
  permission: NotificationPermission | null;
  /** Read again now (after Android's dialog). */
  refresh: () => void;
}

/**
 * What both hooks below share: the state, a re-read each time the app comes
 * back (the user changes the permission in the phone's settings, outside the
 * app), and the two re-reads: read (cancellable) and refresh (guarded by mount).
 */
function usePermissionReads(enabled: boolean): NotificationPermissionView & {
  read: () => () => void;
} {
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  const read = useCallback(() => {
    let live = true;
    void readNotificationPermission().then(next => {
      if (live) setPermission(next);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelLast: (() => void) | undefined;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      cancelLast?.();
      cancelLast = read();
    });
    return () => {
      cancelLast?.();
      subscription.remove();
    };
  }, [enabled, read]);

  const refresh = useCallback(() => {
    void readNotificationPermission().then(next => {
      if (mountedRef.current) setPermission(next);
    });
  }, []);

  return { permission: enabled ? permission : null, read, refresh };
}

/**
 * The phone's notification permission for a screen that shows it, read when
 * the screen gains focus, when the app comes back, and when the caller asks
 * (after Android's dialog).
 */
export function useNotificationPermission(enabled: boolean): NotificationPermissionView {
  const { permission, read, refresh } = usePermissionReads(enabled);
  useFocusEffect(useCallback(() => (enabled ? read() : undefined), [enabled, read]));
  return { permission, refresh };
}

/**
 * The same for a view that may render outside a screen's navigation context
 * (a modal's content): read when it mounts, again each time the screen it
 * sits on gains focus (when there is one: a tab kept mounted while the user
 * changed the permission on another screen), on each return to the app and
 * when the caller asks.
 */
export function useNotificationPermissionOnMount(enabled: boolean): NotificationPermissionView {
  const { permission, read, refresh } = usePermissionReads(enabled);
  // The context, not useNavigation: that one throws outside a navigator.
  const navigation = useContext(NavigationContext);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelLast = read();
    const unsubscribe = navigation?.addListener('focus', () => {
      cancelLast();
      cancelLast = read();
    });
    return () => {
      cancelLast();
      unsubscribe?.();
    };
  }, [enabled, navigation, read]);
  return { permission, refresh };
}
