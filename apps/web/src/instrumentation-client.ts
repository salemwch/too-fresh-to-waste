import * as Sentry from '@sentry/nextjs';

import { sentryBrowserEnvironment } from '@/lib/sentry-environment';

const sentryEnabled = process.env.NODE_ENV !== 'development';

// Client-side Sentry initialization.
// Next.js 15 picks this file up automatically for browser initialization.
// Replaces the deprecated sentry.client.config.ts convention (not supported by Turbopack).
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: sentryBrowserEnvironment(window.location.hostname),

  // 10% trace sampling in production to keep quota low
  tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,

  // Always record replays on error; sample 10% of healthy sessions. Read when
  // the replay integration is added below, not here.
  replaysOnErrorSampleRate: 1.0,
  replaysSessionSampleRate: 0.1,

  // Replay is added once the page is idle, below.
  integrations: [],

  // Disabled in development — use browser console instead
  enabled: sentryEnabled,

  // Suppress known noise that doesn't represent real bugs
  ignoreErrors: [
    'AbortError',
    'NetworkError when attempting to fetch resource',
    'Failed to fetch',
    'Load failed',
    'ChunkLoadError',
    /Loading chunk \d+ failed/,
    /Loading CSS chunk \d+ failed/,
    // Safari private browsing storage errors
    'SecurityError: The operation is insecure',
    // Browser extension errors (MetaMask, Web3 wallets)
    'func sseError not found',
  ],

  // Drop errors from browser extensions and in-app browser bridges
  beforeSend(event) {
    const frames = event.exception?.values?.[0]?.stacktrace?.frames;
    if (frames?.length) {
      const hasAppCode = frames.some(
        f =>
          f.filename &&
          !f.filename.startsWith('<') &&
          !f.filename.includes('inpage.js') &&
          !f.filename.includes('content-script') &&
          !f.filename.includes('extensions/'),
      );
      if (!hasAppCode) return null;
    }
    return event;
  },
});

/*
 * Session Replay, loaded after the page has loaded and gone idle.
 *
 * In `Sentry.init` it was bundled into the first-load chunk and started during
 * hydration on every page view: with replaysOnErrorSampleRate 1.0 it records
 * every session into a buffer, so a full DOM snapshot and a MutationObserver
 * ran on the main thread before the page was interactive. Lighthouse measured
 * 250-450 ms less JavaScript on a throttled phone without it (2026-10-19,
 * .claude/work/web-performance.md).
 *
 * Sentry's documented lazy-loading pattern. The sample rates above still
 * apply: the integration reads them from the client when it is added. What is
 * given up is a replay of an error thrown in the first seconds, before this
 * runs; the error itself is still reported.
 */
function addReplay(): void {
  void import('@sentry/nextjs').then(lazySentry => {
    Sentry.addIntegration(
      lazySentry.replayIntegration({
        // Mask all text + block media to avoid PII in replays
        maskAllText: true,
        blockAllMedia: true,
      }),
    );
  });
}

function addReplayWhenIdle(): void {
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(addReplay, { timeout: 5000 });
  } else {
    // Safari before 18 has no requestIdleCallback.
    setTimeout(addReplay, 2000);
  }
}

if (sentryEnabled) {
  if (document.readyState === 'complete') {
    addReplayWhenIdle();
  } else {
    window.addEventListener('load', addReplayWhenIdle, { once: true });
  }
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
