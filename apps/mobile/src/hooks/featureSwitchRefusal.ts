import axios from 'axios';

import { FEATURE_SWITCH_ERROR_CODES } from '@foodwaste/shared';

/**
 * The API refused a request because a kill switch is off (403 with one of
 * `FEATURE_SWITCH_ERROR_CODES`): delivery, Google sign-in or sign-up. The app
 * was still offering it, so its copy of `GET /config/features` is out of date.
 * `useFeatureFlags` listens and refetches, and the screen stops offering it.
 * The refused request still fails for its caller, with the server's message.
 */

const listeners = new Set<() => void>();
const CODES: ReadonlySet<string> = new Set(FEATURE_SWITCH_ERROR_CODES);

/** Whether an API error code is a kill-switch refusal. */
export function isFeatureSwitchCode(code: unknown): boolean {
  return typeof code === 'string' && CODES.has(code);
}

export function noteFeatureSwitchRefusal(error: unknown): void {
  if (!axios.isAxiosError(error) || error.response?.status !== 403) return;
  const body = error.response.data as { code?: unknown } | undefined;
  if (!isFeatureSwitchCode(body?.code)) return;
  listeners.forEach(listener => listener());
}

export function subscribeFeatureSwitchRefusal(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
