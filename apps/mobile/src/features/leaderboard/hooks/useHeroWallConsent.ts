import { useMutation, useQueryClient } from '@tanstack/react-query';

import { leaderboardService, normaliseHeroWallChoice } from '../services/leaderboardService';

import type {
  HeroWallChoice,
  HeroWallConsent,
  LoyaltyAccount,
} from '@/features/loyalty/types/loyalty.types';

const LOYALTY_ACCOUNT_KEY = ['loyalty', 'account'];

/** An account served before the field existed has no `heroWall`: both off. */
const HERO_WALL_OFF: Readonly<HeroWallConsent> = Object.freeze({
  optedIn: false,
  showPhoto: false,
  optedInAt: null,
  updatedAt: null,
});

/**
 * Heroes Wall consent, optimistic: the switch moves at once, a failed request
 * puts the previous account back, and the account is refetched either way so
 * the server's timestamps replace the guess.
 *
 * The choice is normalised before it touches the cache as well as before it is
 * sent, so the cache can never hold the forbidden `off + photo` state either.
 */
export function useHeroWallConsent() {
  const queryClient = useQueryClient();

  return useMutation({
    /*
     * Run even when the device reports offline. The default (`online`) pauses
     * the mutation until the network returns, leaving the switch flipped with
     * no request in flight and no error. Sent anyway, an offline toggle fails
     * fast, rolls back and says so.
     */
    networkMode: 'always',
    mutationFn: (choice: HeroWallChoice) => leaderboardService.updateHeroWallConsent(choice),
    onMutate: async (choice: HeroWallChoice) => {
      await queryClient.cancelQueries({ queryKey: LOYALTY_ACCOUNT_KEY });
      const previous = queryClient.getQueryData<LoyaltyAccount>(LOYALTY_ACCOUNT_KEY);
      const next = normaliseHeroWallChoice(choice);

      queryClient.setQueryData<LoyaltyAccount>(LOYALTY_ACCOUNT_KEY, old => {
        if (!old) return old;
        return { ...old, heroWall: { ...(old.heroWall ?? HERO_WALL_OFF), ...next } };
      });

      return { previous };
    },
    onError: (_err, _choice, context) => {
      if (context?.previous) {
        queryClient.setQueryData(LOYALTY_ACCOUNT_KEY, context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: LOYALTY_ACCOUNT_KEY });
    },
  });
}
