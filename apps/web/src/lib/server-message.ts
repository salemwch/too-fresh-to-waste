import { readApiError } from '@foodwaste/shared';

/**
 * The server's message for a failed request, or null.
 *
 * The API answers in the page's language (the API client sends
 * Accept-Language) with copy written for the reader, so it is shown as is. A
 * failure with no message (the request never got an answer, or a proxy error
 * page) gives null, and the caller shows its own translated fallback.
 */
export function serverMessage(error: unknown): string | null {
  const response = (error as { response?: { data?: unknown } } | null)?.response;
  return readApiError(response?.data).message ?? null;
}
