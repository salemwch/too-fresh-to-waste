/**
 * Today on the Tunis calendar ("2026-10-29"). The component re-renders when
 * the day changes, at midnight in Tunis or when the app comes back to the
 * foreground on a later day, and not otherwise.
 *
 * Use it wherever a label or a query depends on the day, so a screen left open
 * across midnight moves on with it (see `services/tunisDayClock.ts`).
 */

import { useSyncExternalStore } from 'react';

import { getTunisToday, subscribeTunisToday } from '@/services/tunisDayClock';

export function useTunisToday(): string {
  return useSyncExternalStore(subscribeTunisToday, getTunisToday);
}
