'use client';

import { useCallback, useEffect, useRef } from 'react';
import { classifySessionFailure, readApiError, type UserResponse } from '@foodwaste/shared';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { useAuthStore } from '@/lib/auth';
import { onSessionSignal } from '@/lib/session-channel';
import { hasSessionHint, isProtectedPathname } from '@/lib/session-hint';
import type { authService } from '@/services/auth.service';

/*
 * The API client (axios) is loaded only when there is a session to talk about.
 * An anonymous visitor on a public page makes no call at all (finding 5,
 * `hasSessionHint`), so imported statically it was ~49 KB on every page for
 * nothing (2026-10-27). Protected pages import their services directly anyway.
 */
const loadAuthService = () => import('@/services/auth.service').then(module => module.authService);
const loadRefresh = () => import('@/lib/api-client').then(module => module.performRefreshOnce);

const REFRESH_INTERVAL_MS = 13 * 60 * 1000; // 13 minutes — access token TTL is 15 min

/** A 429 on the check waits this long, a couple of times, before it counts as unreachable. */
const RATE_LIMIT_WAIT_MS = 3000;

/**
 * A signed-in tab back in view checks its session again, at most this often,
 * counted from the last time it asked (answered or not): switching back and
 * forth between tabs, or during an outage, makes one request, not one per switch.
 */
const RECHECK_MIN_GAP_MS = 30 * 1000;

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

/**
 * The server answered for someone else: another account signed in, in another
 * tab, and this one missed it (asleep, in the back/forward cache). Nothing of
 * the account on screen may stay, in memory or on screen: its cached data, its
 * selected establishment, its order socket. A fresh page load is the one thing
 * that guarantees all of it, so the caller reloads instead of merging.
 */
function isAnotherAccount(fresh: UserResponse): boolean {
  const current = useAuthStore.getState().user;
  return current !== null && current.userId !== fresh.userId;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore(s => s.isAuthenticated);
  const sessionEndReason = useAuthStore(s => s.sessionEndReason);
  const sessionCheckRequest = useAuthStore(s => s.sessionCheckRequest);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** When this tab last asked the server about its session (ms since epoch). */
  const checkedAtRef = useRef(0);
  /** The GET /auth/me in flight, if any. */
  const profileRequestRef = useRef<ReturnType<typeof authService.getProfile> | null>(null);
  const pathname = usePathname();
  const queryClient = useQueryClient();

  // One request per thing: the load check, the back-in-view check and another
  // tab's refresh can ask at the same moment, and they share one GET /auth/me.
  const fetchProfile = useCallback(() => {
    checkedAtRef.current = Date.now();
    profileRequestRef.current ??= loadAuthService()
      .then(service => service.getProfile())
      .finally(() => {
        profileRequestRef.current = null;
      });
    return profileRequestRef.current;
  }, []);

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

    // A first visit to a public page by a browser with no session cookie has
    // nothing to check: the answer would be 401, then a refused refresh, then
    // the signed-out state set here directly (lib/session-hint.ts). Only the
    // check on mount is skipped; a requested one (another tab signed in, a
    // retry) always asks, and a protected page always asks.
    const isFirstCheck = sessionCheckRequest === 0;
    if (isFirstCheck && !isProtectedPathname(pathname) && !hasSessionHint(document.cookie)) {
      store.setLoading(false);
      return;
    }

    let cancelled = false;

    async function check(rateLimitRetries = 2) {
      try {
        const response = await fetchProfile();
        if (cancelled) return;
        if (isAnotherAccount(response.data.data)) {
          window.location.reload();
          return;
        }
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
        const performRefreshOnce = await loadRefresh();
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

  // ── Back in view: is the session still there? ──────────────────────────────
  // The channel below reaches the tabs that are listening. It cannot reach a
  // tab that missed the message (asleep, frozen, or held in the back/forward
  // cache), a browser without BroadcastChannel, or a session that ended
  // outside this browser: signed out on another device, an account an admin
  // disabled, a refresh token that ran out. So a signed-in tab checks again
  // when someone looks at it: on `visibilitychange`, the trigger TanStack
  // Query v5 uses for window focus (`focus` also fires for dialogs and
  // devtools), and on a restore from the back/forward cache, whose page is a
  // snapshot of any age, so that one skips the minimum gap.
  //
  // A quiet check: the page stays on screen while it runs, a server that
  // cannot answer changes nothing (that says nothing about the session; the
  // page's own requests will show the outage), and only a session the server
  // refuses ends here. Data queries keep refetchOnWindowFocus off; this is the
  // one request a returning tab makes, because it is the one about access.
  useEffect(() => {
    if (!isAuthenticated) return;
    // Signed in just now, and only ever on a server's word: the check above,
    // a sign-in, a verified email. (The store is not persisted.)
    checkedAtRef.current = Date.now();
    // This session's checks. One that ends while a check is out must not take
    // that check's answer: it belongs to the session before, not to the next.
    let active = true;

    async function recheck() {
      try {
        const response = await fetchProfile();
        if (!active) return;
        if (isAnotherAccount(response.data.data)) {
          window.location.reload();
          return;
        }
        // patchUser never signs an ended session back in.
        useAuthStore.getState().patchUser(response.data.data);
      } catch (err) {
        const auth = useAuthStore.getState();
        // The refresh a 401 sets off has usually ended it already (and told
        // the other tabs); ending it again would only announce it twice.
        if (!active || !auth.isAuthenticated) return;
        const failure = failureOf(err);
        if (failure === 'session-over') auth.endSession('expired');
        if (failure === 'suspended') auth.endSession('suspended');
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const elapsed = Date.now() - checkedAtRef.current;
      // A clock set back makes this negative: that says nothing, so check.
      if (elapsed >= 0 && elapsed < RECHECK_MIN_GAP_MS) return;
      void recheck();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void recheck();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [isAuthenticated, fetchProfile]);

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
            fetchProfile()
              .then(res => {
                if (isAnotherAccount(res.data.data)) {
                  window.location.reload();
                  return;
                }
                useAuthStore.getState().patchUser(res.data.data);
              })
              .catch(() => undefined);
          }, 1000);
          break;
      }
    });

    return () => {
      unsubscribe();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [fetchProfile]);

  return <>{children}</>;
}
