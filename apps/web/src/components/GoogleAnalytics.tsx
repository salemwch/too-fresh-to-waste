'use client';

import { useEffect, useSyncExternalStore } from 'react';

import { readConsent, subscribeToConsent, type ConsentState } from '@/lib/analytics-consent';
import { MEASUREMENT_ID, startGoogleAnalytics, stopGoogleAnalytics } from '@/lib/google-analytics';

/*
 * Consent and Do Not Track live in the browser, not in React. Reading them
 * through useSyncExternalStore means the decision is derived, not copied into
 * state, so it cannot drift from what is stored.
 *
 * Both take a server snapshot that keeps analytics off: nothing is decided
 * during SSR, and the real values are read on the client without a hydration
 * mismatch (this component renders nothing either way).
 */

declare global {
  interface Window {
    /** Legacy DNT location (older Safari / IE); `navigator.doNotTrack` is the standard one. */
    doNotTrack?: string;
  }
}

/** DNT is fixed for the life of the document, so there is nothing to subscribe to. */
const subscribeToDnt = (): (() => void) => () => {};

const getDntEnabled = (): boolean =>
  navigator.doNotTrack === '1' ||
  window.doNotTrack === '1' ||
  // @ts-expect-error - IE/Edge legacy property
  navigator.msDoNotTrack === '1';

const noOnServer = (): boolean => false;
const unsetOnServer = (): ConsentState => 'unset';

/**
 * Runs `task` once the page has loaded and the main thread is idle, so gtag.js
 * (~150 KB) never competes with hydration (.claude/work/web-performance.md).
 * Returns a cancel function.
 */
function whenPageIdle(task: () => void): () => void {
  let cancelled = false;
  let idleHandle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = () => {
    if (cancelled) return;
    if ('requestIdleCallback' in window) {
      idleHandle = window.requestIdleCallback(() => !cancelled && task(), { timeout: 5000 });
    } else {
      // Safari before 18 has no requestIdleCallback.
      timer = setTimeout(() => !cancelled && task(), 2000);
    }
  };

  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });

  return () => {
    cancelled = true;
    window.removeEventListener('load', run);
    if (idleHandle !== undefined && 'cancelIdleCallback' in window) {
      window.cancelIdleCallback(idleHandle);
    }
    if (timer !== undefined) clearTimeout(timer);
  };
}

interface GoogleAnalyticsProps {
  measurementId: string;
  /** Whether to respect Do Not Track browser settings. Default: true */
  respectDNT?: boolean;
  /** Whether analytics is enabled. Can be controlled via feature flag. Default: true */
  enabled?: boolean;
}

/**
 * Google Analytics 4, behind explicit consent (lib/analytics-consent.ts).
 *
 * - Starts only once the visitor has pressed Accept. A first visit, no stored
 *   choice, an unreadable or invalid one, or Decline: no Google script is
 *   requested and nothing is sent.
 * - Starts after the page has loaded and gone idle.
 * - A withdrawal stops it on this page at once and deletes its cookies
 *   (lib/google-analytics.ts). So does any state that is not consent, which
 *   also clears `_ga` cookies left by the earlier opt-out behaviour.
 * - Respects Do Not Track; can be disabled by environment or feature flag.
 *
 * Mounted once, in the root layout, so a client-side navigation never mounts
 * it again; the loader is idempotent besides.
 */
export function GoogleAnalytics({
  measurementId,
  respectDNT = true,
  enabled = true,
}: Readonly<GoogleAnalyticsProps>) {
  const consent = useSyncExternalStore(subscribeToConsent, readConsent, unsetOnServer);
  const dntEnabled = useSyncExternalStore(subscribeToDnt, getDntEnabled, noOnServer);

  const allowed =
    enabled &&
    MEASUREMENT_ID.test(measurementId) &&
    consent === 'accepted' &&
    !(respectDNT && dntEnabled);

  useEffect(() => {
    if (allowed) return whenPageIdle(() => startGoogleAnalytics(measurementId));
    stopGoogleAnalytics(measurementId);
    return undefined;
  }, [allowed, measurementId]);

  return null;
}
