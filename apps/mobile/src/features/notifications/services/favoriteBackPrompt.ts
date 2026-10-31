/**
 * "An offer was just saved, online": the one signal the first-save consent
 * sheet waits for. `useFavoriteToggle` raises it; `FavoriteBackConsentHost`,
 * mounted once in the signed-in tree, listens and decides whether to ask
 * (only when the server says `promptEligible`).
 *
 * Module-level rather than Redux or a context: it carries no state, only the
 * moment, and the heart must never wait on it. With no host mounted the
 * request is dropped, which is the right answer for a signed-out tree.
 */

type Listener = () => void;

let listener: Listener | null = null;

export const favoriteBackPrompt = {
  /** Called after an offer is saved online. Never for a removal or an offline save. */
  request(): void {
    listener?.();
  },

  /** The host's subscription; returns the unsubscribe. One host at a time. */
  subscribe(next: Listener): () => void {
    listener = next;
    return () => {
      if (listener === next) listener = null;
    };
  },
};
