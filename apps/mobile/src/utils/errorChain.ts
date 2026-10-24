/**
 * Reading a failure whatever wraps it: the HTTP status and the backend's code,
 * wherever they sit.
 *
 * services/apiClient rejects with categorizeError's plain object (the
 * AxiosError is its `originalError`) only when categorizeError sets
 * `shouldShowOfflineBanner`: axios codes ECONNABORTED, ENOTFOUND, EAI_AGAIN,
 * ECONNREFUSED and ERR_NETWORK, and statuses 500, 502, 503 and 504
 * (utils/errorCategorization). Everything else, 501 and other 5xx included,
 * arrives as the raw AxiosError. A feature service may wrap either in
 * its own Error (`cause`, utils/serviceError). ErrorHandler classifies by these,
 * and the offline queue decides from them whether a refused write is kept.
 *
 * A leaf module, with no app imports, so the queue can use it without loading
 * the error UI (toasts, i18n) that ErrorHandler needs.
 */

import { apiErrorCode } from '@foodwaste/shared';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

/**
 * The error and what it wraps, outermost first: a service's Error keeps what
 * apiClient rejected as `cause` (toServiceError), and categorizeError's object
 * keeps the AxiosError as `originalError`. Bounded, and a cycle stops it.
 */
export const errorChain = (error: unknown): Record<string, unknown>[] => {
  const chain: Record<string, unknown>[] = [];
  let current: unknown = error;
  while (isRecord(current) && chain.length < 5 && !chain.includes(current)) {
    chain.push(current);
    current = current['cause'] ?? current['originalError'];
  }
  return chain;
};

/** The HTTP status anywhere in the chain: an Axios response, or a service's `httpStatus`. */
export const httpStatusIn = (chain: readonly Record<string, unknown>[]): number | undefined => {
  for (const link of chain) {
    const response = link['response'];
    if (isRecord(response) && typeof response['status'] === 'number') return response['status'];
    if (typeof link['httpStatus'] === 'number') return link['httpStatus'];
  }
  return undefined;
};

/** The HTTP status of the reply a failure carries, or undefined when there was none. */
export const httpStatusOf = (error: unknown): number | undefined => httpStatusIn(errorChain(error));

/**
 * The backend's stable code (`REVIEW_ALREADY_EXISTS`) from the reply's body,
 * anywhere in the chain. A service's Error copies that code from the same body
 * and keeps the AxiosError as `cause` (toServiceError), so the body is always
 * reached. An Error's own `code` is not read: on an AxiosError it is axios's
 * transport code (`ERR_BAD_REQUEST`), never the backend's.
 */
export const apiErrorCodeOf = (error: unknown): string | undefined => {
  for (const link of errorChain(error)) {
    const code = apiErrorCode(link);
    if (code !== undefined) return code;
  }
  return undefined;
};
