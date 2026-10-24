/**
 * Which account the offline write queue works for, from the auth state.
 *
 * The queue sends, shows and replaces only the signed-in account's writes
 * (OfflineWriteQueue `ownerId`). Only AUTHENTICATED sets an owner, and only
 * UNAUTHENTICATED and SESSION_EXPIRED clear it: the states the analytics
 * identity follows too. Every other state leaves it as it is. AUTHENTICATED
 * comes back on each token refresh and rehydration, and clearing the owner on
 * the way through would pause the queue and refuse a tap for nothing.
 */

import { AuthFlowState } from '@/features/auth/types';

/**
 * @returns the owner to set, `null` to clear it, or `undefined` to leave it as
 *   it is.
 */
export function queueOwnerFor(
  flowState: AuthFlowState,
  userId: string | null,
): string | null | undefined {
  if (flowState === AuthFlowState.AUTHENTICATED) return userId ?? undefined;
  if (flowState === AuthFlowState.UNAUTHENTICATED || flowState === AuthFlowState.SESSION_EXPIRED) {
    return null;
  }
  return undefined;
}
