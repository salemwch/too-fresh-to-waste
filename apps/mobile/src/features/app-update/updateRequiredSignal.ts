import axios from 'axios';

/**
 * Set once the API refuses a request from this build with 426
 * APP_UPDATE_REQUIRED (`AppVersionGuard`), from any client: apiClient, or the
 * auth service's own axios calls. It never resets: the build cannot become
 * newer while it runs. `useAppUpdate` reads it, so the blocking update screen
 * opens even when `GET /config/app-version` itself could not be read.
 */

let refused = false;
const listeners = new Set<() => void>();

export function noteUpdateRequired(error: unknown): void {
  if (refused || !axios.isAxiosError(error) || error.response?.status !== 426) return;
  const body = error.response.data as { code?: unknown } | undefined;
  if (body?.code !== 'APP_UPDATE_REQUIRED') return;
  refused = true;
  listeners.forEach(listener => listener());
}

export function subscribeUpdateRequired(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isUpdateRequiredByServer(): boolean {
  return refused;
}
