/**
 * useShowAfterDelay Hook
 *
 * DESIGN.md §15.3: a wait under 300 ms shows nothing, because a flashed
 * placeholder is worse than the wait; from 300 ms a skeleton shows. This
 * turns "still waiting" into "show the loading state now".
 *
 * @module useShowAfterDelay
 */

import { useEffect, useState } from 'react';

/** DESIGN.md §15.3: below this, a wait shows no loading state. */
export const LOADING_STATE_DELAY_MS = 300;

/**
 * True once `waiting` has stayed true for `delayMs`; false again in the same
 * render `waiting` turns false, so content never sits behind a stale skeleton.
 *
 * @example
 * ```tsx
 * const showSkeleton = useShowAfterDelay(query.data === undefined);
 * ```
 */
export function useShowAfterDelay(waiting: boolean, delayMs = LOADING_STATE_DELAY_MS): boolean {
  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!waiting) {
      setElapsed(false);
      return undefined;
    }
    const timer = setTimeout(() => setElapsed(true), delayMs);
    return () => clearTimeout(timer);
  }, [waiting, delayMs]);

  return waiting && elapsed;
}
