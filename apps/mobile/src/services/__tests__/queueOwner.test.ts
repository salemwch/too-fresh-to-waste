/**
 * Which account the offline queue works for, in every auth state.
 *
 * Getting it wrong either way is silent: an owner left set after sign-out sends
 * one account's writes with another's session, and an owner cleared in a
 * passing state (a token refresh, MFA) refuses every offline tap with "could
 * not save". The enum is walked in full, so a state added later has to be
 * placed here rather than defaulting into one of those.
 */

import { AuthFlowState } from '@/features/auth/types';

import { queueOwnerFor } from '../queueOwner';

const ALL_FLOW_STATES = Object.values(AuthFlowState) as AuthFlowState[];

const CLEARS = new Set([AuthFlowState.UNAUTHENTICATED, AuthFlowState.SESSION_EXPIRED]);

describe('queueOwnerFor', () => {
  it('sets the signed-in account once authenticated', () => {
    expect(queueOwnerFor(AuthFlowState.AUTHENTICATED, 'user-1')).toBe('user-1');
  });

  it('leaves the owner as it is when authenticated with no user id yet', () => {
    expect(queueOwnerFor(AuthFlowState.AUTHENTICATED, null)).toBeUndefined();
  });

  it.each([...CLEARS])('clears the owner on %s', state => {
    expect(queueOwnerFor(state, 'user-1')).toBeNull();
  });

  it.each(
    ALL_FLOW_STATES.filter(state => state !== AuthFlowState.AUTHENTICATED && !CLEARS.has(state)),
  )('leaves the owner as it is on %s', state => {
    expect(queueOwnerFor(state, 'user-1')).toBeUndefined();
  });
});
