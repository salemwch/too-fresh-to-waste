import { readApiError } from '@foodwaste/shared';

/**
 * The message to show for a failed sign-in.
 *
 * The backend already answers in the page's language (the API client sends
 * Accept-Language) with copy written for users, including the lockout, the
 * suspended account and the unverified email - so it is shown as is. This
 * used to map each error type to a hardcoded English sentence, which every
 * French and Arabic user saw. Translated fallbacks cover a response with no
 * message at all (the server never answered, or a proxy error page).
 *
 * Returns the fallback as a key, not as text, so the page translates it with
 * a literal key the i18n key check can see (a `t` passed in from another file
 * hid both keys from it).
 */
export type LoginErrorMessage = { text: string } | { key: 'networkError' | 'loginError' };

export function loginErrorMessage(error: unknown): LoginErrorMessage {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (!response?.status) {
    return { key: 'networkError' };
  }
  const message = readApiError(response.data).message ?? null;
  return message === null ? { key: 'loginError' } : { text: message };
}
