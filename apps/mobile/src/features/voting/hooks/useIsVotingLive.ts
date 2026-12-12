import { useActiveVotingCycle } from './useVoting';

/**
 * Whether a vote is open now (the cycle is ACTIVE or BALLOT_OPEN): the Profile
 * tab's dot shows it and the tab's name says it, so both read this one rule.
 * False while the first answer is still loading.
 */
export function useIsVotingLive(): boolean {
  const { cycle, isLoading } = useActiveVotingCycle();
  return (
    !isLoading && cycle !== null && (cycle.status === 'ACTIVE' || cycle.status === 'BALLOT_OPEN')
  );
}
