import { toast } from 'sonner';

/**
 * The error toast of one action on a page (a save, a bulk change, an offer
 * action).
 *
 * A failed request changed nothing, so its toast stays until dismissed
 * (DESIGN.md §13.10), and a new failure replaces the last one instead of
 * stacking. Once the action goes through, the refusal no longer holds:
 * `clear()` takes it down, so it does not sit beside the result.
 */
export interface ActionErrorToast {
  /**
   * Shows `message` in place of this action's previous error, with the
   * server's `reference` under it when one came (`useFailureCopy`).
   */
  show: (message: string, reference?: string | null) => void;
  /** Takes the error down; a no-op when none is shown. */
  clear: () => void;
}

/**
 * `name` is the toast id while one error is shown. After a clear the next
 * error takes a new id: sonner 1.7 keeps a dismissed toast in its store and
 * merges a toast sent with the same id into it during the exit animation,
 * which would carry the dismissal over and take the new error down with it.
 * A toast the user closed (its close button, a swipe) is retired the same
 * way, for the same reason.
 */
export function actionErrorToast(name: string): ActionErrorToast {
  let generation = 0;
  let shown = false;
  const id = (): string => (generation === 0 ? name : `${name}-${generation}`);
  const retire = (): void => {
    shown = false;
    generation += 1;
  };
  return {
    show(message, reference = null) {
      const shownAs = generation;
      toast.error(message, {
        id: id(),
        // Always set: a replacing toast merges into the shown one (same id),
        // so a reference left out would keep the previous failure's.
        description: reference ?? undefined,
        duration: Infinity,
        // Only the toast still on screen (any retire moves the generation on).
        onDismiss: () => {
          if (generation === shownAs) retire();
        },
      });
      shown = true;
    },
    clear() {
      if (!shown) return;
      toast.dismiss(id());
      retire();
    },
  };
}
