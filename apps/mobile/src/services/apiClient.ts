/**
 * Centralized API Client with Automatic Token Refresh
 *
 * Features:
 * - Automatic access token injection
 * - 401 detection and token refresh
 * - Request retry after refresh
 * - Secure token storage integration
 * - Inflight request cancellation on logout
 * - Race-free token refresh with promise locks
 *
 * CONCURRENCY GUARANTEES:
 * - Promise-based refresh lock prevents duplicate refresh attempts
 * - AbortController cancels inflight requests on logout
 * - No unwrap() usage (safe error handling)
 * - Local-only logout on refresh failure (prevents 401 cascades)
 */

import axios, { type AxiosInstance, type AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { environment } from '@/config/environment';
import { noteUpdateRequired } from '@/features/app-update/updateRequiredSignal';
import { noteFeatureSwitchRefusal } from '@/hooks/featureSwitchRefusal';
import { APP_BUILD_HEADERS, APP_USER_AGENT } from '@/native/AppBuild';
import { getCurrentLanguage } from '@/i18n';
import { getInFlightRefresh, refreshTokenSafe } from '@/services/authRefresh';
import {
  createTrackedAbortController,
  releaseTrackedAbortController,
} from '@/services/requestCancellation';
import { SecureStorage } from '@/services/SecureStorage';
import { recordServerTime } from '@/services/serverClock';
import { getSessionHandlers } from '@/services/sessionHandlers';
import { getAppDispatch } from '@/store/storeAccessor';
import { categorizeError } from '@/utils/errorCategorization';
import { Logger, NetworkLogger } from '@/utils/logger';
import { decodeEntitiesDeep } from '@/utils/strings';

import type { AppDispatch } from '@/store';
import type { ApiResponse } from '@foodwaste/shared';

/**
 * Extended request config with timing metadata
 */
interface RequestConfigWithTiming extends InternalAxiosRequestConfig {
  requestStartTime?: number;
  _retry?: boolean;
}

/**
 * Backend response envelope — alias for the canonical type in @foodwaste/shared.
 *
 * All services should use this (or the shared `ApiResponse` directly).
 *
 * **Usage:**
 * ```typescript
 * const response = await apiClient.get<BackendApiResponse<User>>('/users/profile');
 * const user = unwrapBackendResponse(response);
 * ```
 */
export type BackendApiResponse<T> = ApiResponse<T>;

/**
 * ✅ CENTRALIZED RESPONSE UNWRAPPING UTILITY
 *
 * Extracts the actual data payload from nested backend response structure.
 * Eliminates `.data.data.data` anti-pattern throughout the codebase.
 *
 * **Why centralize unwrapping?**
 * - Single source of truth for response parsing
 * - Defensive against API structure changes
 * - Clear error messages when structure is invalid
 * - Type-safe extraction with runtime validation
 * - Easy to add zod validation later
 *
 * **Error handling:**
 * - Validates response structure before extraction
 * - Throws descriptive errors with context
 * - Logs invalid responses for debugging
 *
 * @param response - Axios response containing BackendApiResponse
 * @param context - Optional context for error logging (e.g., 'user profile fetch')
 * @returns The unwrapped data payload
 * @throws Error if response structure is invalid
 *
 * @example
 * ```typescript
 * // Before (fragile, triple-nesting)
 * const user = response.data.data.data; // ❌
 *
 * // After (clean, safe)
 * const user = unwrapBackendResponse(response, 'user profile'); // ✅
 * ```
 */
export function unwrapBackendResponse<T>(
  response: { data: BackendApiResponse<T> },
  context?: string,
): T {
  // ────────────────────────────────────────────────────────────────────────
  // 1. VALIDATE RESPONSE STRUCTURE
  // ────────────────────────────────────────────────────────────────────────

  const responseData = (response as { data?: unknown }).data;

  if (responseData === undefined || responseData === null || typeof responseData !== 'object') {
    const error = new Error(
      `Invalid response structure: missing data wrapper${context ? ` for ${context}` : ''}`,
    );
    Logger.error('Response unwrapping failed: missing data wrapper', {
      context,
      hasData: responseData !== undefined && responseData !== null,
      dataType: typeof responseData,
    });
    throw error;
  }

  const backendResponse = responseData as BackendApiResponse<T>;

  // Check for required fields
  if (typeof backendResponse.status !== 'number') {
    const error = new Error(
      `Invalid response: missing or invalid status field${context ? ` for ${context}` : ''}`,
    );
    Logger.error('Response unwrapping failed: invalid status', {
      context,
      status: backendResponse.status,
      statusType: typeof backendResponse.status,
    });
    throw error;
  }

  if (typeof backendResponse.message !== 'string') {
    // Message is optional for some endpoints, just warn
    Logger.warn('Response missing message field', {
      context,
      hasMessage: 'message' in backendResponse,
    });
  }

  // data field can be null for DELETE operations
  if (!('data' in backendResponse)) {
    const error = new Error(
      `Invalid response: missing data field${context ? ` for ${context}` : ''}`,
    );
    // Only the field names: a reply without `data` may still carry a token or a
    // two-step secret at the top level, and logs leave the phone.
    Logger.error('Response unwrapping failed: missing data field', {
      context,
      fields: Object.keys(backendResponse),
    });
    throw error;
  }

  // ────────────────────────────────────────────────────────────────────────
  // 2. EXTRACT DATA PAYLOAD
  // ────────────────────────────────────────────────────────────────────────

  const data = backendResponse.data;

  // Log successful unwrapping (debug level)
  Logger.debug('Response unwrapped successfully', {
    context,
    status: backendResponse.status,
    hasData: data !== null && data !== undefined,
    dataType: Array.isArray(data) ? 'array' : typeof data,
  });

  return data;
}

/**
 * Create axios instance with base configuration
 */
const createApiClient = (): AxiosInstance => {
  const client = axios.create({
    baseURL: environment.api.baseUrl,
    timeout: environment.api.timeout,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...APP_BUILD_HEADERS,
      'User-Agent': APP_USER_AGENT,
    },
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Request Interceptor - Add Auth Token + AbortController
  // ──────────────────────────────────────────────────────────────────────────
  client.interceptors.request.use(
    async (config: InternalAxiosRequestConfig) => {
      // ✅ TYPE SAFETY: Use typed config instead of `any`
      const configWithTiming = config as RequestConfigWithTiming;
      configWithTiming.requestStartTime = Date.now();

      // ✅ PER-REQUEST ABORT CONTROLLER: Create and attach to this request.
      // Compose rather than replace — TanStack Query passes its own signal into
      // queryFn, and overwriting it silently disables query cancellation, so
      // superseded requests (fast filter/search typing) would keep racing.
      const abortController = createTrackedAbortController();
      const callerSignal = config.signal as AbortSignal | undefined;

      if (callerSignal !== undefined) {
        if (callerSignal.aborted) {
          abortController.abort();
        } else {
          callerSignal.addEventListener('abort', () => abortController.abort(), { once: true });
        }
      }

      config.signal = abortController.signal;

      // Read access token from Keychain — authoritative source.
      // Never read tokens from Redux state (tokens must not live in Redux).
      let accessToken = await SecureStorage.getAccessToken();

      /*
       * No token, but a refresh is already running: wait for it rather than
       * sending an unauthenticated request.
       *
       * On a cold start or a resume, recovery is mid-flight and the Keychain
       * has not been written yet. Firing regardless guarantees a 401 on every
       * protected endpoint, and each of those 401s drives another pass through
       * the response interceptor's refresh-and-retry path. This is the same
       * approach the major auth SDKs take — the token getter awaits an
       * in-flight refresh instead of handing back nothing.
       *
       * Deliberately does not *start* a refresh. A request is not evidence
       * that the session needs renewing, and starting one here would fire on
       * every anonymous call to a public endpoint. Public endpoints are also
       * why this cannot simply reject: with no refresh running there is no
       * wait, and the request proceeds unauthenticated exactly as before.
       */
      if (accessToken == null) {
        const inFlightRefresh = getInFlightRefresh();

        if (inFlightRefresh !== null) {
          Logger.debug('[API-CLIENT] No token yet — awaiting in-flight refresh', {
            url: config.url,
          });
          await inFlightRefresh;
          accessToken = await SecureStorage.getAccessToken();
        }
      }

      if (accessToken != null) {
        config.headers.Authorization = `Bearer ${accessToken}`;
      } else {
        Logger.warn('[API-CLIENT] No access token in Keychain — request sent without auth', {
          url: config.url,
        });
      }

      config.headers['Accept-Language'] = getCurrentLanguage();

      NetworkLogger.logRequest(
        config.url ?? '',
        config.method?.toUpperCase() ?? 'GET',
        config.headers,
      );

      return config;
    },
    error => {
      Logger.error('[API-CLIENT] Request interceptor error', {}, error);
      return Promise.reject(error);
    },
  );

  // ──────────────────────────────────────────────────────────────────────────
  // Response Interceptor - Handle 401 & Token Refresh
  // ──────────────────────────────────────────────────────────────────────────
  client.interceptors.response.use(
    response => {
      // ✅ TYPE SAFETY: Use typed config instead of `any`
      const configWithTiming = response.config as RequestConfigWithTiming;
      const duration = Date.now() - (configWithTiming.requestStartTime ?? 0);
      NetworkLogger.logResponse(response.config.url ?? '', response.status, duration);

      // ✅ CLEANUP: Remove abort controller from tracking (request completed successfully)
      releaseTrackedAbortController(response.config.signal);

      // The envelope timestamp is the server's clock: order deadlines are
      // decided against it, never against the phone's (see serverClock.ts).
      recordServerTime(response.data);

      // Decode HTML entities in all string values of the response body.
      // The backend sanitization layer HTML-encodes text for XSS prevention,
      // but React Native <Text> is not a browser and renders entities literally.
      // This runs iteratively so double-encoded strings (&amp;amp; → &amp; → &)
      // are fully resolved in a single pass through the interceptor.
      response.data = decodeEntitiesDeep(response.data);

      return response;
    },
    async (error: AxiosError) => {
      // ✅ TYPE SAFETY: Use typed config instead of `any`
      const originalRequest = error.config as RequestConfigWithTiming | undefined;
      releaseTrackedAbortController(originalRequest?.signal);

      // Error envelopes carry the server's timestamp too.
      recordServerTime(error.response?.data);
      // 426: the API no longer serves this build; the blocking update screen opens.
      noteUpdateRequired(error);
      // 403 from a kill switch: the app was offering something that is off.
      noteFeatureSwitchRefusal(error);

      // ✅ FIXED: Typo and arithmetic error (was requestStartStartTime, was using Boolean with arithmetic)
      const duration = Date.now() - (originalRequest?.requestStartTime ?? 0);
      NetworkLogger.logResponse(originalRequest?.url ?? '', error.response?.status ?? 0, duration);

      // ──────────────────────────────────────────────────────────────────────────
      // ERROR CATEGORIZATION: Distinguish auth failures from network errors
      // ──────────────────────────────────────────────────────────────────────────
      const categorizedError = categorizeError(error);

      // NETWORK/SERVER ERRORS: Log but do NOT set global offline state.
      // The offline banner is driven by real device connectivity (NetInfo),
      // not by API errors. Server errors (500, ECONNREFUSED) ≠ device offline.
      if (categorizedError.shouldShowOfflineBanner) {
        Logger.warn('[API-CLIENT] Network/server error detected (session preserved)', {
          category: categorizedError.category,
          message: categorizedError.message,
          shouldRetry: categorizedError.shouldRetry,
        });

        // Return error - let each screen handle it via its own error state
        return Promise.reject(categorizedError);
      }

      // AUTH FAILURES: Clear session and logout
      if (categorizedError.shouldLogout) {
        Logger.warn('[API-CLIENT] Auth failure detected - clearing session', {
          category: categorizedError.category,
          status: error.response?.status,
        });

        // Clear auth state (handled below in 401 flow)
        // Continue to 401 handling...
      }

      // Handle 401 Unauthorized - delegate to shared refresh pipeline
      //
      // Concurrency is guaranteed by services/authRefresh.ts — all callers
      // (this interceptor, the session middleware, background tasks) share
      // one promise-based lock. No local refreshLock / failedQueue needed:
      // if multiple 401s arrive in parallel they all await the same
      // refreshTokenSafe() promise, and their request-interceptor retries
      // pick up the freshly-written access token from Redux state.
      if (
        error.response?.status === 401 &&
        originalRequest != null &&
        originalRequest._retry !== true
      ) {
        Logger.debug('[API-CLIENT] 401 Unauthorized detected', {
          url: originalRequest.url,
        });

        // The session work (refresh, sign-out) is handed in by the store
        // setup, not imported: the auth slice reaches this file, so importing
        // it back made a cycle (services/sessionHandlers.ts). A 401 before
        // that wiring cannot refresh and has no verdict on the token, so the
        // session is kept, as for any refresh that failed to run.
        const sessionHandlers = getSessionHandlers();
        if (sessionHandlers === null) {
          Logger.error(
            '[API-CLIENT] 401 before the session handlers were registered, session preserved',
            { url: originalRequest.url },
            new Error('Session handlers not registered'),
          );
          return Promise.reject(error);
        }

        originalRequest._retry = true;

        const dispatch = getAppDispatch<AppDispatch>();
        Logger.info('[API-CLIENT] Requesting shared token refresh');
        const refreshResult = await refreshTokenSafe(dispatch);

        if (refreshResult.success) {
          Logger.info('[API-CLIENT] Shared refresh succeeded, retrying request', {
            url: originalRequest.url,
          });
          // Strip the stale Authorization header so the request interceptor
          // injects the fresh one on retry.
          if (originalRequest.headers !== undefined) {
            delete originalRequest.headers.Authorization;
          }
          return client(originalRequest);
        }

        /*
         * Only a token the server positively rejected may cost the user their
         * session.
         *
         * This used to read "not a network error ⇒ fatal", which made every
         * other way a refresh can fail destructive: a 5xx, a timeout, an
         * unexpected throw, or `No refresh token available` from the
         * cold-start Keychain race. That last one signed out users whose
         * sessions were perfectly valid — REACT-NATIVE-13/12/14 in Sentry.
         *
         * Preserving a session that is genuinely dead costs one more 401 on
         * the next request, which this same path handles. Clearing one that
         * was alive costs the user their login. The asymmetry decides the
         * default.
         */
        if (refreshResult.isTokenRejected !== true) {
          Logger.warn('[API-CLIENT] Shared refresh failed, session preserved', {
            isNetworkError: refreshResult.isNetworkError,
            error: refreshResult.error,
          });
          return Promise.reject(error);
        }

        // The refresh token was rejected by the server. This is the one case
        // where the session is genuinely gone and clearing it is correct.
        //
        // Network failures no longer need their own branch: they carry
        // isTokenRejected false and are preserved by the guard above, which
        // is what the removed branch did.
        Logger.error(
          '[API-CLIENT] Shared refresh failed (fatal), clearing local session',
          { error: refreshResult.error },
          new Error(refreshResult.error ?? 'Token refresh failed'),
        );

        // Begins the phone's unlink (with no access token), clears the query
        // cache and resets the auth state, in that order. The unlink works in
        // the background once the Keychain is cleared, never waited for.
        const startDeviceUnlink = sessionHandlers.endRejectedSession(dispatch);

        // SecureStorage is already imported statically at the top of this file
        // (and used in the request interceptor), so the dynamic import that used
        // to be here loaded nothing new — it only shadowed the real binding.
        SecureStorage.clearAll()
          .catch(err => {
            Logger.error('[API-CLIENT] Failed to clear secure storage', {}, err as Error);
          })
          .finally(startDeviceUnlink);

        return Promise.reject(error);
      }

      // Handle other errors
      return Promise.reject(error);
    },
  );

  return client;
};

/**
 * Shared API client instance
 * Use this for all API calls to get automatic token management
 */
export const apiClient = createApiClient();
