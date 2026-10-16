import { create } from 'zustand';
import type { UserResponse } from '@foodwaste/shared';

import { announceSession, type BroadcastEndReason } from './session-channel';

// ─── Legacy localStorage cleanup ────────────────────────────────────────────
// Previous versions cached the user profile in localStorage under 'wfa_user'.
// Remove it once on load so no PII lingers in client-side storage.
function clearLegacyUserCache() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem('wfa_user');
    // The old cross-tab refresh notice, now sent on a BroadcastChannel.
    window.localStorage.removeItem('wfa_tokens_ts');
  } catch {
    // Ignore — private browsing or quota errors
  }
}

// ─── Types ───────────────────────────────────────────────────────────────────
interface AuthState {
  user: UserResponse | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isLoggingOut: boolean;
  /** Active establishment for org owners with multiple locations. null = "All Locations". */
  activeEstablishmentId: string | null;
  /**
   * Why the last session ended without the user signing out, or null. Set by
   * `endSession`; read by AuthGuard to say why it sends someone to sign in.
   */
  sessionEndReason: SessionEndReason | null;
  /**
   * The session could not be checked at all: the server did not answer, or
   * answered 5xx or 429 (`classifySessionFailure` says "transient"). Says nothing
   * about the session, so AuthGuard must neither redirect nor show the page:
   * redirecting on it bounced merchants between /login and the dashboard
   * whenever the backend was down, because the edge middleware, which still
   * holds a valid access cookie, sent /login straight back.
   */
  isUnreachable: boolean;
  /** Bumped to ask AuthProvider to check the session again (retry, reconnect). */
  sessionCheckRequest: number;
}

/**
 * - `expired`: the refresh can never succeed.
 * - `suspended`: the account was disabled.
 * - `signed-out`: the user signed out in another tab.
 *
 * One list with the reasons the tabs tell each other (lib/session-channel), so
 * a reason one tab can announce is always one the next can act on.
 */
export type SessionEndReason = BroadcastEndReason;

interface AuthActions {
  setUser: (user: UserResponse | null) => void;
  patchUser: (patch: Partial<UserResponse>) => void;
  setAuthenticated: (isAuthenticated: boolean) => void;
  setLoading: (isLoading: boolean) => void;
  logout: () => void;
  endSession: (reason: SessionEndReason, options?: { fromAnotherTab?: boolean }) => void;
  markUnreachable: () => void;
  requestSessionCheck: () => void;
  setActiveEstablishmentId: (id: string | null) => void;
}

type AuthStore = AuthState & AuthActions;

// ─── Store ───────────────────────────────────────────────────────────────────
//
// Auth tokens are NEVER stored in JavaScript memory.
// The backend sets HttpOnly cookies (access_token, refresh_token) that are
// completely inaccessible to client-side code (XSS-proof).
//
// Route protection is handled by Next.js middleware, which verifies the JWT
// server-side using jose — no client-side flag cookies needed.
//
// This store only holds the user profile (for UI rendering) and a boolean
// flag for client-side conditional rendering (e.g. show/hide nav items).
// The isAuthenticated flag is set by AuthProvider after GET /auth/me succeeds.
export const useAuthStore = create<AuthStore>((set, get) => ({
  // State — isLoading starts TRUE so AuthGuard shows a skeleton until the
  // AuthProvider's rehydration effect completes. Without this, the guard sees
  // isLoading=false + isAuthenticated=false on the first render and immediately
  // redirects to /login before the session is verified.
  user: null,
  isAuthenticated: false,
  isLoading: true,
  isLoggingOut: false,
  activeEstablishmentId: null,
  sessionEndReason: null,
  isUnreachable: false,
  sessionCheckRequest: 0,

  // Actions
  setUser: user => {
    set({ user, isAuthenticated: !!user });
  },

  /**
   * Change fields on the signed-in user (an optimistic update, its rollback, a
   * new avatar) without touching whether anyone is signed in. `setUser` also
   * sets `isAuthenticated`, so a rollback after a refused refresh used it to
   * sign the ended session back in. With no user, this does nothing.
   */
  patchUser: patch => {
    set(state => (state.user ? { user: { ...state.user, ...patch } } : {}));
  },

  setAuthenticated: isAuthenticated => {
    // Clear the isLoggingOut flag on re-authentication so guards behave correctly
    // if the user logs back in after a logout in the same browser session.
    set(
      isAuthenticated
        ? { isAuthenticated, isLoggingOut: false, sessionEndReason: null, isUnreachable: false }
        : { isAuthenticated },
    );
  },

  setLoading: isLoading => set({ isLoading }),

  logout: () => {
    set({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      isLoggingOut: true,
      activeEstablishmentId: null,
      sessionEndReason: null,
    });
  },

  /**
   * The session ended without the user asking: a refresh that can never succeed,
   * or a disabled account. Not `logout`: that one marks a user-initiated sign-out
   * whose handler navigates, so AuthGuard stands aside. Here nothing navigates.
   * A protected page's AuthGuard sees the cleared state and sends the user to
   * sign in; a public page simply carries on, signed out. The network layer
   * never redirects: that is what bounced every anonymous visitor from the
   * homepage to /login (2026-10-15).
   *
   * The other tabs are told, unless the end came from one of them (which would
   * echo between tabs forever). They share these cookies, so they are signed
   * out too, and now stop showing protected data at once. Not during a
   * sign-out either: a request refused while POST /auth/logout clears the
   * cookies is that sign-out, which tells the tabs itself, as "signed-out".
   */
  endSession: (reason: SessionEndReason, options = {}) => {
    if (!options.fromAnotherTab && !get().isLoggingOut) announceSession({ type: 'ended', reason });
    set(state =>
      // A sign-out in progress keeps its own navigation: a request refused in
      // the moment between POST /auth/logout and the page unloading must not
      // clear isLoggingOut, or AuthGuard would blank the page and race it.
      state.isLoggingOut
        ? { user: null, isAuthenticated: false, isLoading: false, isUnreachable: false }
        : {
            user: null,
            isAuthenticated: false,
            isLoading: false,
            isLoggingOut: false,
            activeEstablishmentId: null,
            sessionEndReason: reason,
            isUnreachable: false,
          },
    );
  },

  /** The check could not reach the server. The session itself is untouched. */
  markUnreachable: () => set({ isUnreachable: true, isLoading: false }),

  requestSessionCheck: () => set(state => ({ sessionCheckRequest: state.sessionCheckRequest + 1 })),

  setActiveEstablishmentId: (id: string | null) => set({ activeEstablishmentId: id }),
}));

// Run legacy cleanup once when this module loads (client-side only).
clearLegacyUserCache();
