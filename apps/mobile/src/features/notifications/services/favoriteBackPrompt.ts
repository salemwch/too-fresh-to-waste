/**
 * "An offer was just saved, or a shop followed, online": the one signal the
 * first-save consent sheet waits for. `useFavoriteWrite` raises it (the heart
 * and "Follow shop"); `FavoriteBackConsentHost`,
 * mounted once in the signed-in tree, listens and decides whether to ask
 * (consumers only, and only when the server says `promptEligible`).
 *
 * Module-level rather than Redux or a context: it carries no state, only the
 * moment, and the heart must never wait on it. With no host mounted the
 * request is dropped, which is the right answer for a signed-out tree.
 */

import type { AccessibilityInfo } from 'react-native';

/** What a screen reader's focus goes back to when the sheet closes (DESIGN.md §13.5): the heart. */
type FocusTarget = Parameters<typeof AccessibilityInfo.sendAccessibilityEvent>[0];
export interface FocusReturn {
  readonly current: FocusTarget | null;
}

type Listener = (returnFocus: FocusReturn | undefined) => void;

let listener: Listener | null = null;

export const favoriteBackPrompt = {
  /**
   * Called when an offer is saved online: after the server took it, or, when
   * a write for the offer was already queued, right after the queue's flush
   * started (before it confirms; PLAN.md decision 1). Never for a removal or
   * an offline save. `returnFocus` is the heart that was tapped.
   */
  request(returnFocus?: FocusReturn): void {
    listener?.(returnFocus);
  },

  /** The host's subscription; returns the unsubscribe. One host at a time. */
  subscribe(next: Listener): () => void {
    listener = next;
    return () => {
      if (listener === next) listener = null;
    };
  },
};
