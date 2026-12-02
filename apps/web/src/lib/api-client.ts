import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { classifySessionFailure, readApiError, type ApiError } from '@foodwaste/shared';
import { API_BASE_URL } from './api-base-url';
import { parseBlobErrorBody } from './blob-error-body';
import { useAuthStore } from './auth';
import { announceSession } from './session-channel';
import { currentPageLocale } from './page-locale';

// API_BASE_URL documents the direct and proxy modes. NEXT_PUBLIC_WS_URL is
// always the actual backend origin (Socket.IO, media, health).

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15_000,
  withCredentials: true, // Browser auto-sends HttpOnly cookies set by backend
  headers: {
    'Content-Type': 'application/json',
  },
});

// Every request says which language the page is in, so backend errors come
// back translated (the response `message`) with a stable `code` to branch on.
apiClient.interceptors.request.use(config => {
  config.headers.set('Accept-Language', currentPageLocale());
  return config;
});

// ─── Refresh mutex + request queue ───────────────────────────────────────────
// Single boolean flag + queue shared by BOTH the reactive interceptor and the
// proactive AuthProvider interval.  Only one refresh is ever in-flight.
let isRefreshing = false;
let failedQueue: Array<{
  resolve: (result: string) => void;
  reject: (error: unknown) => void;
}> = [];

function processQueue(error: unknown, result: string | null) {
  failedQueue.forEach(promise => {
    if (error) {
      promise.reject(error);
    } else if (result) {
      promise.resolve(result);
    }
  });
  failedQueue = [];
}

/**
 * Shared token-refresh entry point used by BOTH the reactive 401 interceptor
 * and the proactive AuthProvider interval.
 *
 * Guarantees:
 * - Only ONE refresh request is ever in-flight (mutex + queue).
 * - The refresh token is sent automatically via the HttpOnly cookie
 *   (browser attaches it because withCredentials=true and path matches).
 * - On success: backend sets new HttpOnly cookies via Set-Cookie header.
 * - When the session can never be refreshed (401, 400 session/refresh-missing,
 *   403 account inactive): calls endSession() to clear it. Never navigates.
 * - On 429 (rate limited): retries once after Retry-After delay.
 * - On network/server errors: throws without touching the session.
 */
export async function performRefreshOnce(): Promise<string> {
  // If a refresh is already in-flight, queue and wait for its result.
  if (isRefreshing) {
    return new Promise<string>((resolve, reject) => {
      failedQueue.push({ resolve, reject });
    });
  }

  isRefreshing = true;

  try {
    if (process.env.NODE_ENV === 'development') {
      console.info('[API] performRefreshOnce — starting token refresh');
    }

    await doRefreshRequest();

    processQueue(null, 'refreshed');
    return 'refreshed';
  } catch (err) {
    processQueue(err, null);

    // What the failure means for the session, decided where every client
    // decides it (classifySessionFailure, @foodwaste/shared) and pinned against
    // the real server's answers by a MongoDB integration spec. Read by code: an
    // older check read a top-level `error` field the global filter never sent.
    // 400 SESSION_EXPIRED / REFRESH_TOKEN_MISSING used to count as a network
    // error, which kept a dead session signed in and let the merchant socket
    // retry the refresh forever. Network errors, 5xx and 429 keep the session.
    const status = (err as { response?: { status?: number } })?.response?.status;
    const errorBody = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
    const failure = classifySessionFailure(status, readApiError(errorBody).code);

    // Ending the session clears state and nothing else. This layer never
    // navigates: route protection owns that (middleware on the server,
    // AuthGuard on protected layouts). It used to replace the page with /login
    // here, and since a visitor with no session at all gets 400
    // REFRESH_TOKEN_MISSING, every anonymous visit to the homepage (whose
    // session check calls /auth/me) was bounced to sign-in (2026-10-15).
    if (failure === 'session-over') {
      if (process.env.NODE_ENV === 'development') {
        console.error('[API] performRefreshOnce — refresh cannot succeed, ending session', {
          status,
        });
      }
      useAuthStore.getState().endSession('expired');
    } else if (failure === 'suspended') {
      if (process.env.NODE_ENV === 'development') {
        console.error('[API] performRefreshOnce — account suspended', { status, errorBody });
      }
      useAuthStore.getState().endSession('suspended');
    } else {
      if (process.env.NODE_ENV === 'development') {
        console.warn('[API] performRefreshOnce — network/server error, keeping session', {
          status,
        });
      }
    }

    throw err;
  } finally {
    isRefreshing = false;
  }
}

async function doRefreshRequest(retryCount = 1): Promise<void> {
  try {
    // Empty body — the backend reads the refresh token from the HttpOnly cookie.
    // Bare axios (not apiClient, to avoid its 401 interceptor), so the page
    // locale is set here: the backend stores it as the account email language,
    // and the browser default would overwrite the language the user chose.
    await axios.post(
      `${API_BASE_URL}/auth/refresh`,
      {},
      { withCredentials: true, headers: { 'Accept-Language': currentPageLocale() } },
    );

    // Backend already set new HttpOnly cookies via Set-Cookie header.
    // Tell the other tabs, so they re-read the user (session-channel).
    announceSession({ type: 'refreshed' });

    if (process.env.NODE_ENV === 'development') {
      console.info('[API] performRefreshOnce — token refresh succeeded');
    }
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;

    // 429 — rate limited. Wait and retry once so a transient spike doesn't kill the session.
    if (status === 429 && retryCount > 0) {
      const retryAfter =
        Number(
          (err as { response?: { headers?: Record<string, string> } })?.response?.headers?.[
            'retry-after'
          ],
        ) || 5;
      await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
      return doRefreshRequest(retryCount - 1);
    }

    throw err;
  }
}

// No request interceptor needed — browser auto-sends HttpOnly cookies.
// The backend JWT strategy extracts the access_token cookie as fallback
// after checking the Authorization header (mobile path).

// Response interceptor — handle 401 with token refresh
apiClient.interceptors.response.use(
  response => response,
  async (error: AxiosError<ApiError>) => {
    // A download's refusal arrives as a Blob: read it back to the API's JSON
    // first, so the page shows the server's reason and reference.
    if (error.response) {
      error.response.data = (await parseBlobErrorBody(error.response.data)) as ApiError;
    }

    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    // Only attempt refresh on 401, not on login/refresh endpoints
    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !originalRequest.url?.includes('/auth/login') &&
      !originalRequest.url?.includes('/auth/refresh')
    ) {
      originalRequest._retry = true;

      if (process.env.NODE_ENV === 'development') {
        console.warn(
          `[API] 401 on ${originalRequest.method?.toUpperCase()} ${originalRequest.url} — attempting token refresh`,
        );
      }

      try {
        await performRefreshOnce();
        // Retry — browser auto-sends the fresh HttpOnly cookie
        return apiClient(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  },
);
