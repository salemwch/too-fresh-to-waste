/**
 * ERROR CATEGORIZATION FOR RESILIENT AUTH
 *
 * Distinguishes between auth failures (logout required) and network errors (keep session).
 * Implements production-grade error handling similar to Facebook/WhatsApp.
 *
 * @security Never logout users for network issues - only for explicit auth failures
 */

import { readApiError } from '@foodwaste/shared';

import i18n from '@/i18n';

import type { AxiosError } from 'axios';

/**
 * Error categories determine app behavior
 */
enum ErrorCategory {
  /** Auth failure - logout required (401, 403, 404 on auth endpoints) */
  AUTH_FAILURE = 'AUTH_FAILURE',

  /** Network error - show offline banner, keep session (500, timeout, DNS) */
  NETWORK_ERROR = 'NETWORK_ERROR',

  /** Business logic error - show to user, no logout (400, 422) */
  BUSINESS_ERROR = 'BUSINESS_ERROR',

  /** Unknown error - log and show generic message */
  UNKNOWN = 'UNKNOWN',
}

/**
 * Categorized error with metadata
 */
interface CategorizedError {
  category: ErrorCategory;
  originalError: AxiosError | Error;
  message: string;
  shouldLogout: boolean;
  shouldShowOfflineBanner: boolean;
  shouldRetry: boolean;
  retryAfterMs?: number;
}

/**
 * Categorize error to determine correct handling strategy
 *
 * @param error - Axios error or generic Error
 * @returns Categorized error with handling instructions
 */
export function categorizeError(error: AxiosError | Error): CategorizedError {
  // ────────────────────────────────────────────────────────────────────────
  // 1. NETWORK ERRORS (keep session, show offline banner)
  // ────────────────────────────────────────────────────────────────────────

  if ('code' in error) {
    const axiosError = error;

    // Network timeout
    if (axiosError.code === 'ECONNABORTED') {
      return {
        category: ErrorCategory.NETWORK_ERROR,
        originalError: error,
        message: i18n.t('errors.categorized.timeout'),
        shouldLogout: false,
        shouldShowOfflineBanner: true,
        shouldRetry: true,
        retryAfterMs: 3000,
      };
    }

    // DNS failure / No internet
    if (axiosError.code === 'ENOTFOUND' || axiosError.code === 'EAI_AGAIN') {
      return {
        category: ErrorCategory.NETWORK_ERROR,
        originalError: error,
        message: i18n.t('errors.categorized.offline'),
        shouldLogout: false,
        shouldShowOfflineBanner: true,
        shouldRetry: true,
        retryAfterMs: 5000,
      };
    }

    // Connection refused (backend down)
    if (axiosError.code === 'ECONNREFUSED') {
      return {
        category: ErrorCategory.NETWORK_ERROR,
        originalError: error,
        message: i18n.t('errors.categorized.unreachable'),
        shouldLogout: false,
        shouldShowOfflineBanner: true,
        shouldRetry: true,
        retryAfterMs: 5000,
      };
    }

    // Network error (generic)
    if (axiosError.code === 'ERR_NETWORK') {
      return {
        category: ErrorCategory.NETWORK_ERROR,
        originalError: error,
        message: i18n.t('errors.categorized.offline'),
        shouldLogout: false,
        shouldShowOfflineBanner: true,
        shouldRetry: true,
        retryAfterMs: 3000,
      };
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // 2. HTTP STATUS CODE ERRORS
  // ────────────────────────────────────────────────────────────────────────

  if ('response' in error && error.response !== undefined && error.response !== null) {
    const axiosError = error;
    const status = axiosError.response?.status;

    // 500 Internal Server Error - Backend issue (keep session)
    if (status === 500) {
      return {
        category: ErrorCategory.NETWORK_ERROR,
        originalError: error,
        message: i18n.t('errors.categorized.serverRetrying'),
        shouldLogout: false,
        shouldShowOfflineBanner: true,
        shouldRetry: true,
        retryAfterMs: 5000,
      };
    }

    // 502/503/504 - Service unavailable (keep session)
    if (status === 502 || status === 503 || status === 504) {
      return {
        category: ErrorCategory.NETWORK_ERROR,
        originalError: error,
        message: i18n.t('errors.categorized.unavailable'),
        shouldLogout: false,
        shouldShowOfflineBanner: true,
        shouldRetry: true,
        retryAfterMs: 10000,
      };
    }

    // 401 Unauthorized - Session expired (logout)
    if (status === 401) {
      return {
        category: ErrorCategory.AUTH_FAILURE,
        originalError: error,
        message: i18n.t('errors.categorized.sessionExpired'),
        shouldLogout: true,
        shouldShowOfflineBanner: false,
        shouldRetry: false,
      };
    }

    // 403 Forbidden - Permission denied (NOT a session failure).
    // 403 means "you're authenticated but not allowed" — wrong role,
    // rate-limited, or account suspended. None of these mean the session
    // is invalid. Show an error message; never destroy the session.
    if (status === 403) {
      return {
        category: ErrorCategory.BUSINESS_ERROR,
        originalError: error,
        message: extractErrorMessage(axiosError),
        shouldLogout: false,
        shouldShowOfflineBanner: false,
        shouldRetry: false,
      };
    }

    // 404 on auth endpoints - User not found (logout)
    // SECURITY: Treat as auth failure to prevent user enumeration
    if (status === 404 && isAuthEndpoint(axiosError.config?.url)) {
      return {
        category: ErrorCategory.AUTH_FAILURE,
        originalError: error,
        message: i18n.t('errors.categorized.sessionExpired'),
        shouldLogout: true,
        shouldShowOfflineBanner: false,
        shouldRetry: false,
      };
    }

    // 400/422 - Business logic error (show to user, no logout)
    if (status === 400 || status === 422) {
      return {
        category: ErrorCategory.BUSINESS_ERROR,
        originalError: error,
        message: extractErrorMessage(axiosError),
        shouldLogout: false,
        shouldShowOfflineBanner: false,
        shouldRetry: false,
      };
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // 3. UNKNOWN ERROR (log and show generic message)
  // ────────────────────────────────────────────────────────────────────────

  return {
    category: ErrorCategory.UNKNOWN,
    originalError: error,
    message: i18n.t('errors.generic'),
    shouldLogout: false,
    shouldShowOfflineBanner: false,
    shouldRetry: false,
  };
}

/**
 * Check if URL is an auth endpoint
 * Auth endpoints: /auth/*, /users/me, etc.
 */
function isAuthEndpoint(url?: string): boolean {
  if (!url) return false;

  const authPatterns = [
    '/auth/refresh',
    '/auth/login',
    '/auth/logout',
    '/auth/verify-email',
    '/auth/me',
    '/users/me',
  ];

  return authPatterns.some(pattern => url.includes(pattern));
}

/**
 * Extract user-friendly error message from axios error.
 *
 * A response with a `code` carries a message the backend wrote for users, in
 * the app's language (apiClient sends Accept-Language): shown as is. Only a
 * body without one - an older backend, a framework default - goes through
 * sanitizeErrorMessage. That filter blocks anything containing "not found",
 * "cannot", "failed to" in English, so applied to coded messages it replaced
 * real English copy ("You cannot cancel this order") with a generic line while
 * the same error in French or Arabic got through.
 */
function extractErrorMessage(error: AxiosError): string {
  const data = error.response?.data;
  const info = readApiError(data);
  if (info.code !== undefined && info.message !== undefined) {
    return info.message;
  }

  // Not the API's JSON (a proxy page, a plain string) is never shown.
  let raw: string | undefined;
  if (data !== null && typeof data === 'object') {
    if ('message' in data && typeof data.message === 'string') raw = data.message;
    else if ('error' in data && typeof data.error === 'string') raw = data.error;
  }

  if (!raw) return i18n.t('errors.generic');

  return sanitizeErrorMessage(raw);
}

/** Framework default messages, by what they mean to the user (`errors.categorized.*`). */
const ERROR_MESSAGE_KEY: Readonly<Record<string, string>> = {
  'user not found': 'errors.categorized.sessionExpiredLogin',
  'user not found or inactive': 'errors.categorized.sessionExpiredLogin',
  unauthorized: 'errors.categorized.loginToContinue',
  forbidden: 'errors.categorized.forbidden',
  'internal server error': 'errors.categorized.internal',
  'too many requests': 'errors.categorized.tooManyRequests',
};

function sanitizeErrorMessage(raw: string): string {
  const lower = raw.toLowerCase().trim();
  // Own keys only: a message reading "constructor" must not find Object's.
  const key = Object.prototype.hasOwnProperty.call(ERROR_MESSAGE_KEY, lower)
    ? ERROR_MESSAGE_KEY[lower]
    : undefined;
  if (key !== undefined) return i18n.t(key);

  // Block any message that looks like an internal/technical error
  if (
    lower.includes('not found') ||
    lower.includes('cannot') ||
    lower.includes('failed to') ||
    lower.includes('internal') ||
    lower.includes('exception') ||
    lower.includes('error:') ||
    lower.includes('null') ||
    lower.includes('undefined') ||
    lower.includes('econnrefused') ||
    lower.includes('timeout')
  ) {
    return i18n.t('errors.generic');
  }

  return raw;
}
