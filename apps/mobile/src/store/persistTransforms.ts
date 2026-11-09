/**
 * redux-persist transforms.
 *
 * Split out of store/index.ts so these can be tested without booting the store:
 * importing store/index.ts runs configureStore + persistStore at module scope,
 * which drags in the session middleware and MMKV.
 */

import { createTransform } from 'redux-persist';

import type { LocationState } from '@/store/slices/locationSlice';

import type { AuthState } from '@/features/auth/types';

interface TransientSliceState<TError> {
  error: TError;
  isLoading: boolean;
}

type PersistedSlice<TState extends TransientSliceState<unknown>> = Omit<
  TState,
  'error' | 'isLoading'
>;

interface RootPersistState {
  auth: AuthState;
  location: LocationState;
}

/** Deletes each of `keys` from `state`, which the caller owns. */
const dropKeys = (state: object, keys: Iterable<string>): void => {
  for (const key of keys) {
    delete (state as Record<string, unknown>)[key];
  }
};

/**
 * @param runtimeDefaults per-run flags: stripped on write, forced on read.
 * @param retiredKeys fields the slice no longer has: never written, and
 *   dropped on read, so an older build's copy on disk does not come back.
 */
const createTransientStateTransform = <TState extends TransientSliceState<unknown>>(
  reducerKey: keyof RootPersistState,
  errorValue: TState['error'],
  runtimeDefaults: Partial<TState> = {},
  retiredKeys: readonly string[] = [],
) =>
  createTransform<TState, PersistedSlice<TState>, RootPersistState, RootPersistState>(
    inboundState => {
      const { error: _error, isLoading: _isLoading, ...rest } = inboundState;
      dropKeys(rest, Object.keys(runtimeDefaults));
      dropKeys(rest, retiredKeys);
      return rest;
    },
    outboundState => {
      const restored = {
        ...outboundState,
        isLoading: false,
        error: errorValue,
        // Applied unconditionally, so devices already holding a stale `true`
        // from before this fix are corrected on their next launch — no
        // PERSIST_VERSION bump needed.
        ...runtimeDefaults,
      };
      dropKeys(restored, retiredKeys);
      return restored as TState;
    },
    { whitelist: [reducerKey as string] },
  );

/**
 * Auth carries two flags describing what *this launch* has done, not durable
 * session state:
 *
 *   isUserSynced        — has /auth/me confirmed the user yet this run
 *   isRecoveringSession — is post-resume token recovery in flight
 *
 * Persisting `isUserSynced` was a live bug. It rehydrated as `true`, so
 * ProtectedRoute ran its email-verification gate against the stale Keychain copy
 * before any sync had happened. Someone who verified on another device was shown
 * "Email Verification Required" — the exact case the flag exists to prevent.
 * Its own comment in types/index.ts says as much; persistence quietly defeated it.
 *
 * It also let useCurrentUser fire before the middleware's cold-start sync,
 * making two /auth/me requests per launch instead of one.
 */
export const authTransform = createTransientStateTransform<AuthState>(
  'auth',
  undefined,
  { isUserSynced: false, isRecoveringSession: false },
  // The pending two-step challenge, which older builds kept here. It is a
  // credential for /auth/mfa/verify and now travels only in MFAVerification's
  // route params (owner decision 2026-11-09).
  ['mfaToken'],
);

export const locationTransform = createTransientStateTransform<LocationState>('location', null);
