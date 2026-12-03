import { readApiError } from '@foodwaste/shared';

/** The parsed body of a failed request's answer, from an Axios error or anything shaped like one. */
function failureBody(error: unknown) {
  const response = (error as { response?: { data?: unknown } } | null)?.response;
  return readApiError(response?.data);
}

/**
 * The server's message for a failed request, or null.
 *
 * The API answers in the page's language (the API client sends
 * Accept-Language) with copy written for the reader, so it is shown as is. A
 * failure with no message (the request never got an answer, or a proxy error
 * page) gives null, and the caller shows its own translated fallback.
 */
export function serverMessage(error: unknown): string | null {
  return failureBody(error).message ?? null;
}

/**
 * The server's reference for a failed request (`errorId`, "ERR-…"), or null.
 *
 * The API logs every failure under this id (`AllExceptionsFilter`: 4xx at
 * WARN, 5xx to Sentry with an `errorId` tag), so a reader who quotes it lets
 * a developer find the exact failure. Null when no answer came from the API.
 */
export function serverReference(error: unknown): string | null {
  return failureBody(error).errorId ?? null;
}

/**
 * The server's error code for a failed request (`code`, e.g.
 * `DAILY_BAGS_UNAVAILABLE`), or null. For a page that acts on one refusal in
 * particular; what the reader sees is still `serverMessage`.
 */
export function serverCode(error: unknown): string | null {
  return failureBody(error).code ?? null;
}
