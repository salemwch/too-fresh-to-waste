'use client';

import { useEffect, useState } from 'react';

/**
 * A wait shorter than this shows nothing (DESIGN.md §15.3): an answer inside
 * it never flashes a skeleton. The web twin of mobile's `useShowAfterDelay`.
 */
const LOADING_STATE_DELAY_MS = 300;

/**
 * True once `active` has held for `delayMs`; false again as soon as it stops.
 * A skeleton keeps its place meanwhile (invisible, silent to a screen reader),
 * so nothing jumps when it appears.
 */
export function useShowAfterDelay(active: boolean, delayMs = LOADING_STATE_DELAY_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => setShown(true), delayMs);
    // Reset as the wait ends, so the next wait starts hidden again.
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [active, delayMs]);
  return active && shown;
}
