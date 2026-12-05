'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useHasMounted } from '@/hooks/useHasMounted';

import {
  type AlertsAvailability,
  type BrowserAlertsConfig,
  AlertsUnsupportedError,
  alertsAvailability,
  browserAlertsConfig,
  registerBrowserAlerts,
  reportAlertsDenied,
  requestAlertsPermission,
  watchAlertsPermission,
} from '@/lib/browser-alerts';

/**
 * Where this browser stands with alerts:
 * - `checking`: before the first effect (server render, first paint);
 * - `hidden`: not configured on this deployment, the feature hides itself;
 * - `unsupported` / `install-on-iphone`: cannot get alerts here as it is;
 * - `prompt`: not asked yet, the button asks;
 * - `registering`: asking Firebase and saving this device;
 * - `denied`: the browser blocks alerts for the site;
 * - `failed`: the last attempt failed, `error` says why;
 * - `on`: this device gets the alerts.
 */
type BrowserAlertsStatus =
  | 'checking'
  | 'hidden'
  | 'unsupported'
  | 'install-on-iphone'
  | 'prompt'
  | 'registering'
  | 'denied'
  | 'failed'
  | 'on';

interface BrowserAlertsState {
  status: BrowserAlertsStatus;
  error: unknown;
}

const CHECKING: BrowserAlertsState = { status: 'checking', error: null };
const HIDDEN: BrowserAlertsState = { status: 'hidden', error: null };
const REGISTERING: BrowserAlertsState = { status: 'registering', error: null };

/**
 * Where the browser stands on load, read without asking anything. A
 * permission already granted means registering at once (silently: Firebase
 * calls the network only when the installation changed or once a week).
 */
function loadStatus(availability: AlertsAvailability | null): BrowserAlertsState {
  if (availability === null) return CHECKING;
  if (availability === 'unconfigured') return HIDDEN;
  if (availability !== 'available') return { status: availability, error: null };
  const permission = Notification.permission;
  if (permission === 'granted') return REGISTERING;
  return { status: permission === 'denied' ? 'denied' : 'prompt', error: null };
}

export function useBrowserAlerts(): BrowserAlertsState & { enable: () => void } {
  // `checking` on the server and during hydration, the browser's own answer after.
  const mounted = useHasMounted();
  const availability = useMemo(() => (mounted ? alertsAvailability() : null), [mounted]);
  const onLoad = useMemo(() => loadStatus(availability), [availability]);
  // What the last attempt (on load, a tap, a permission change) led to; until then, `onLoad`.
  const [attempt, setAttempt] = useState<BrowserAlertsState | null>(null);
  /**
   * A registration is running. One at a time: the tap's own prompt also fires
   * the permission's change event, and both would otherwise register.
   */
  const registering = useRef(false);

  /**
   * Alerts cannot be shown here: the blocked state, or the button when the
   * permission is only reset to ask, and the server is told the way the phones
   * tell it (both are `denied` there).
   */
  const takenBack = useCallback(
    (config: BrowserAlertsConfig, permission: NotificationPermission) => {
      setAttempt({ status: permission === 'denied' ? 'denied' : 'prompt', error: null });
      void reportAlertsDenied(config);
    },
    [],
  );

  /** Registers and saves this device; the caller has already shown `registering`. */
  const connect = useCallback(() => {
    const config = browserAlertsConfig();
    if (config === null || registering.current) return;
    registering.current = true;
    // Read again once it settles: blocked while it ran, its late `granted`
    // post must not be the last word, so the denied report goes after it.
    registerBrowserAlerts(config)
      .then(
        () => {
          if (Notification.permission === 'granted') setAttempt({ status: 'on', error: null });
          else takenBack(config, Notification.permission);
        },
        (error: unknown) => {
          if (error instanceof AlertsUnsupportedError) {
            setAttempt({ status: 'unsupported', error: null });
          } else if (Notification.permission !== 'granted') {
            takenBack(config, Notification.permission);
          } else {
            setAttempt({ status: 'failed', error });
          }
        },
      )
      .finally(() => {
        registering.current = false;
      });
  }, [takenBack]);

  const registersOnLoad = onLoad.status === 'registering';
  useEffect(() => {
    if (registersOnLoad) connect();
  }, [registersOnLoad, connect]);

  /**
   * Already blocked (or not allowed) on load: the server is told once. Only a
   * browser that turned alerts on has anything to report, and the same report
   * is not posted twice while this page lives (`reportAlertsDenied`).
   */
  const takenBackOnLoad = onLoad.status === 'denied' || onLoad.status === 'prompt';
  useEffect(() => {
    const config = browserAlertsConfig();
    if (takenBackOnLoad && config !== null) void reportAlertsDenied(config);
  }, [takenBackOnLoad]);

  /**
   * The permission changed while the page is open (site settings, the
   * browser's own prompt). Taken back: `takenBack`. Granted again: registers
   * as usual.
   */
  useEffect(() => {
    if (availability !== 'available') return;
    return watchAlertsPermission(permission => {
      const config = browserAlertsConfig();
      if (config === null) return;
      if (permission === 'granted') {
        setAttempt(REGISTERING);
        connect();
        return;
      }
      takenBack(config, permission);
    });
  }, [availability, connect, takenBack]);

  /**
   * The button's tap (also Retry). The permission prompt is its first step,
   * inside the gesture. No second tap can overlap: the card shows no button
   * while it is `registering`.
   */
  const enable = useCallback(() => {
    const config = browserAlertsConfig();
    if (config === null) return;
    setAttempt(REGISTERING);
    if (Notification.permission === 'granted') {
      connect();
      return;
    }
    requestAlertsPermission().then(
      permission => {
        if (permission === 'granted') connect();
        // Refused, or dismissed without an answer (the button stays, to ask
        // again later).
        else takenBack(config, permission);
      },
      (error: unknown) => {
        setAttempt({ status: 'failed', error });
      },
    );
  }, [connect, takenBack]);

  const state = attempt ?? onLoad;
  return { status: state.status, error: state.error, enable };
}
