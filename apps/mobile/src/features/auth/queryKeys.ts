/**
 * Auth query keys.
 *
 * Deliberately a leaf module with no imports. The cold-start sync thunk seeds
 * the ['auth','me'] cache, so it needs these keys — and importing them from
 * useCurrentUser would drag apiClient and @/hooks/redux into the thunk's module
 * graph, closing a cycle (store → authSlice → thunks → hooks/redux → store).
 */

export const authKeys = {
  all: ['auth'] as const,
  me: () => [...authKeys.all, 'me'] as const,
  /** GET /auth/mfa/status. Under 'auth', so persister.ts never writes it to disk. */
  mfaStatus: () => [...authKeys.all, 'mfa', 'status'] as const,
  /** GET /auth/sessions: the signed-in devices (with their IP addresses), never on disk. */
  sessions: () => [...authKeys.all, 'sessions'] as const,
} as const;
