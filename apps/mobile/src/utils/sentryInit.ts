import * as Sentry from '@sentry/react-native';
import { Config } from 'react-native-config';

import { Logger } from '@/utils/logger';
import { SENTRY_PRIVACY_OPTIONS } from '@/utils/sentryScrub';

/**
 * The whole Sentry configuration, built in one tested place (audit F-18). It
 * lived inline in App.tsx, where no test could see it: dropping the privacy
 * options, or turning replay masking off, failed nothing.
 */
function buildSentryOptions(dsn: string): Sentry.ReactNativeOptions {
  return {
    dsn,
    enableLogs: false,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1,
    /**
     * Low-volume production tracing, enabled for one reason: app-start and
     * slow/frozen-frame telemetry from real devices. Every startup number we
     * have today comes from one x86 emulator translating arm64 - decisions
     * about startup work need field data, not lab guesses. 10% keeps the
     * quota cost and per-device overhead negligible while the install base is
     * small; revisit the rate before any large marketing push.
     */
    tracesSampleRate: 0.1,
    // Replays on error only, with every text, image and vector masked: stated
    // here rather than left to the SDK's defaults.
    integrations: [
      Sentry.mobileReplayIntegration({
        maskAllText: true,
        maskAllImages: true,
        maskAllVectors: true,
      }),
    ],
    // Last, so no option above can turn PII back on or skip the scrubber.
    ...SENTRY_PRIVACY_OPTIONS,
  };
}

let initialized = false;

/**
 * Called after the first frame paints (see App), so Sentry does not block the
 * JS thread during cold start. The global error handler installed in App.tsx
 * still captures crashes before this runs and forwards them once it has.
 */
export function initSentryIfNeeded(): void {
  if (initialized) return;
  initialized = true;

  try {
    Sentry.init(buildSentryOptions(Config['SENTRY_DSN'] ?? ''));
    Logger.info('[App] Sentry initialized successfully');
  } catch (error) {
    Logger.error('[App] Sentry initialization failed', {}, error as Error);
  }
}
