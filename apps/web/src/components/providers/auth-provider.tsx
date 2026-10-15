'use client';

import { useEffect, useRef } from 'react';
import { classifySessionFailure, readApiError } from '@foodwaste/shared';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { useAuthStore } from '@/lib/auth';
import { performRefreshOnce } from '@/lib/api-client';
import { onSessionSignal } from '@/lib/session-channel';
import { authService } from '@/services/auth.service';

const REFRESH_INTERVAL_MS = 13 * 60 * 1000; // 13 minutes — access token TTL is 15 min

/** A 429 on the check waits this long, a couple of times, before it counts as unreachable. */
const RATE_LIMIT_WAIT_MS = 3000;

// Pages of the sign-in flow itself: nobody there has a session to check yet,
// and verify-email sets the cookies itself, so a check would only end a session
// that is about to start.
const AUTH_FLOW_PAGES = [
  '/login',
  '/register',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
];

/** What a failed request means for the session (see classifySessionFailure). */
function failureOf(err: unknown) {
  const response = (err as { response?: { status?: number; data?: unknown } })?.response;
  return classifySessionFailure(response?.status, readApiError(response?.data).code);
}

function isRateLimited(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status;
  return status === 429;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore(s => s.isAuthenticated);
  const sessionEndReason = useAuthStore(s => s.sessionEndReason);
  const sessionCheckRequest = useAuthStore(s => s.sessionCheckRequest);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pathname = usePathname();
  const queryClient = useQueryClient();

  // ── Drop the ended session's data ───────────────────────────────────────────
  // A user sign-out clears the cache in useAuth().logout. A session that ends
  // on its own (endSession) moves on without a page load, so nothing else would:
  // the last user's orders and profile stayed in memory for whoever signs in
  // next in this tab.
  useEffect(() => {
    if (sessionEndReason) queryClient.clear();
  }, [sessionEndReason, queryClient]);

  // ── Check the session: on mount, and again whenever one is requested ─────────
  // No tokens are read from JS — the browser auto-sends HttpOnly cookies.
  // We verify the session by calling GET /auth/me (cookie-authenticated).
  // A re-check is requested by AuthGuard's "server unreachable" panel (retry,
  // reconnect, tab back in view) and by another tab signing in.
  useEffect(() => {
    const store = useAuthStore.getState();
    const isAuthFlowPage = AUTH_FLOW_PAGES.some(p => pathname.includes(p));
    if (isAuthFlowPage) {
      store.setLoading(false);
      return;
    }

    let cancelled = false;

    async function check(rateLimitRetries = 2) {
      try {
        const response = await authService.getProfile();
        if (cancelled) return;
        const auth = useAuthStore.getState();
        auth.setUser(response.data.data);
        auth.setAuthenticated(true);
        auth.setLoading(false);
      } catch (err) {
        if (cancelled) return;

        // Rate limited (429): wait and retry rather than give up on the check.
        if (isRateLimited(err) && rateLimitRetries > 0) {
          await wait(RATE_LIMIT_WAIT_MS);
          if (!cancelled) await check(rateLimitRetries - 1);
          return;
        }

        const auth = useAuthStore.getState();
        switch (failureOf(err)) {
          case 'session-over':
            // endSession, not logout: logout marks a user sign-out whose handler
            // navigates, which made AuthGuard stand aside and keep rendering a
            // protected page. (A refresh refused inside the interceptor has
            // usually ended it already; ending it twice changes nothing.)
            auth.endSession('expired');
            break;
          case 'suspended':
            // A 403 straight from /auth/me never passes through the refresh,
            // so this is the only place it becomes "suspended".
            auth.endSession('suspended');
            break;
          case 'transient':
            // The server could not be reached, or failed. That says nothing
            // about the session, so nothing is cleared: the check is marked
            // unreachable and AuthGuard shows a retry panel instead of
            // redirecting (which bounced off the edge middleware).
            auth.markUnreachable();
            break;
        }
      }
    }

    void check();
    return () => {
      cancelled = true;
    };
    // pathname is read once per check on purpose: a soft navigation between
    // pages must not re-check the session, only a request does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionCheckRequest]);

  // ── Proactive token refresh every 13 minutes ───────────────────────────────
  // Uses the same performRefreshOnce() mutex as the reactive 401 interceptor,
  // guaranteeing only ONE refresh is ever in-flight regardless of which code
  // path triggers it.
  useEffect(() => {
    if (!isAuthenticated) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      return;
    }

    async function refreshTokens() {
      try {
        await performRefreshOnce();
      } catch {
        // A refresh that can never succeed is handled inside performRefreshOnce
        // (endSession), which also stops this interval by clearing isAuthenticated.
        // Network/server errors are swallowed — the next interval tick will retry.
      }
    }

    intervalRef.current = setInterval(refreshTokens, REFRESH_INTERVAL_MS);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [isAuthenticated]);

  // ── The other tabs ─────────────────────────────────────────────────────────
  // They share these cookies, so what happens to the session in one happens in
  // all of them (lib/session-channel).
  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const unsubscribe = onSessionSignal(signal => {
      const auth = useAuthStore.getState();
      switch (signal.type) {
        case 'ended':
          // Signed out there, so signed out here: drop protected data now
          // instead of at this tab's next request. Not announced back.
          if (auth.isAuthenticated || auth.isUnreachable) {
            auth.endSession(signal.reason, { fromAnotherTab: true });
          }
          break;
        case 'started':
          // Someone signed in elsewhere: check the session here again.
          auth.requestSessionCheck();
          break;
        case 'refreshed':
          // Another tab rotated the tokens. Re-read the user, softly: the
          // cookies may still be settling, so an error here ends nothing; the
          // interval and the 401 interceptor are the recovery paths.
          if (!auth.isAuthenticated) break;
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => {
            authService
              .getProfile()
              .then(res => useAuthStore.getState().patchUser(res.data.data))
              .catch(() => undefined);
          }, 1000);
          break;
      }
    });

    return () => {
      unsubscribe();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, []);

  return <>{children}</>;
}
