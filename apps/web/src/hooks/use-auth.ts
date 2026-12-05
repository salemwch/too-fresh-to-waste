'use client';

import { useCallback } from 'react';
import { useLocale } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/lib/auth';
import { releaseBrowserAlertsOnSignOut } from '@/lib/browser-alerts-sign-out';
import { mfaChallengeOf } from '@/lib/mfa-challenge';
import { announceSession } from '@/lib/session-channel';
import { unsavedChanges } from '@/lib/unsaved-changes';
import { authService } from '@/services/auth.service';
import type { LoginRequest, RegisterRequest } from '@foodwaste/shared';

export function useAuth() {
  const store = useAuthStore();
  const locale = useLocale();
  const queryClient = useQueryClient();

  const login = useCallback(
    async (data: LoginRequest) => {
      store.setLoading(true);
      try {
        const response = await authService.login(data);
        // Two-step verification: no session until the code is checked, so the
        // page asks for it and nothing is marked signed in yet.
        if (mfaChallengeOf(response.data.data) !== null) return response.data.data;
        const { user } = response.data.data;
        // Backend sets HttpOnly cookies (access_token, refresh_token) via
        // Set-Cookie header. No tokens are stored in JavaScript memory.
        store.setAuthenticated(true);
        store.setUser(user);
        // Other tabs share the new cookies: they check the session again.
        if (user) announceSession({ type: 'started' });
        return response.data.data;
      } finally {
        store.setLoading(false);
      }
    },
    [store],
  );

  const register = useCallback(
    async (data: RegisterRequest) => {
      store.setLoading(true);
      try {
        // Registration does NOT return tokens - user must verify email first.
        // Tokens are issued at POST /auth/verify-email (auto-login after verification).
        const response = await authService.register(data);
        return response.data.data;
      } finally {
        store.setLoading(false);
      }
    },
    [store],
  );

  const endSession = useCallback(async () => {
    // Marked before the request, not after: one refused while POST /auth/logout
    // clears the cookies (the back-in-view check, a poll) is this sign-out, and
    // endSession then neither reports it as expired nor tells the other tabs so.
    store.logout();
    // While the session still exists: this browser stops getting the user's
    // alerts (DELETE /notifications/device-token, then Firebase unregister).
    // Best effort and never throws; loading lib/browser-alerts on demand and
    // the release share one time box, so neither holds the sign-out.
    await releaseBrowserAlertsOnSignOut();
    try {
      await authService.logout();
    } catch {
      // Logout should always clear local state even if API fails
    } finally {
      queryClient.clear();
      // The other tabs lost these cookies too: they drop protected data now.
      announceSession({ type: 'ended', reason: 'signed-out' });
      // Hard navigation - guarantees cookies are fully settled before the
      // next page request hits middleware. router.replace() is an RSC fetch
      // that can race with Set-Cookie processing and get redirected back.
      window.location.replace(`/${locale}/login`);
    }
  }, [store, locale, queryClient]);

  /**
   * Signs out. That leaves the page, so a form with unsaved changes asks first
   * (DESIGN.md §15.6) and "Keep editing" keeps the session. The only sign-out
   * this hook offers, so no button can skip the question.
   */
  const logout = useCallback(() => unsavedChanges.leave(() => void endSession()), [endSession]);

  return {
    user: store.user,
    isAuthenticated: store.isAuthenticated,
    isLoading: store.isLoading,
    login,
    register,
    logout,
  };
}
