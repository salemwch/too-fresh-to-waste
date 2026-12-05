'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { useHasMounted } from '@/hooks/useHasMounted';

import {
  AlertsUnsupportedError,
  alertsAvailability,
  browserAlertsConfig,
  registerBrowserAlerts,
  requestAlertsPermission,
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
function loadStatus(): BrowserAlertsState {
  const availability = alertsAvailability();
  if (availability === 'unconfigured') return HIDDEN;
  if (availability !== 'available') return { status: availability, error: null };
  const permission = Notification.permission;
  if (permission === 'granted') return REGISTERING;
  return { status: permission === 'denied' ? 'denied' : 'prompt', error: null };
}

export function useBrowserAlerts(): BrowserAlertsState & { enable: () => void } {
  // `checking` on the server and during hydration, the browser's own answer after.
  const mounted = useHasMounted();
  const onLoad = useMemo(() => (mounted ? loadStatus() : CHECKING), [mounted]);
  // What the last attempt (on load, or a tap) led to; until then, `onLoad`.
  const [attempt, setAttempt] = useState<BrowserAlertsState | null>(null);

  /** Registers and saves this device; the caller has already shown `registering`. */
  const connect = useCallback(() => {
    const config = browserAlertsConfig();
    if (config === null) return;
    registerBrowserAlerts(config).then(
      () => setAttempt({ status: 'on', error: null }),
      (error: unknown) =>
        setAttempt(
          error instanceof AlertsUnsupportedError
            ? { status: 'unsupported', error: null }
            : { status: 'failed', error },
        ),
    );
  }, []);

  const registersOnLoad = onLoad.status === 'registering';
  useEffect(() => {
    if (registersOnLoad) connect();
  }, [registersOnLoad, connect]);

  /**
   * The button's tap (also Retry). The permission prompt is its first step,
   * inside the gesture. No second tap can overlap: the card shows no button
   * while it is `registering`.
   */
  const enable = useCallback(() => {
    if (browserAlertsConfig() === null) return;
    setAttempt(REGISTERING);
    if (Notification.permission === 'granted') {
      connect();
      return;
    }
    requestAlertsPermission().then(
      permission => {
        if (permission === 'granted') connect();
        // Dismissed without an answer: the button stays, to ask again later.
        else setAttempt({ status: permission === 'denied' ? 'denied' : 'prompt', error: null });
      },
      (error: unknown) => {
        setAttempt({ status: 'failed', error });
      },
    );
  }, [connect]);

  const state = attempt ?? onLoad;
  return { status: state.status, error: state.error, enable };
}
