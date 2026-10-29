/**
 * Today on the Tunis calendar, for everything that changes with the day: an
 * offer card says "Tomorrow" until midnight in Tunis and "Today" after it, and
 * Home's Pickup Today / Tomorrow lists are cached per day.
 *
 * Components read it through `useTunisToday`, which re-renders them only when
 * the day changes. One timer serves the whole app, armed while anything reads
 * the day, waking at the next Tunis midnight by the server's clock
 * (`serverNow`). JS timers do not run while the app is in the background, so a
 * phone left on Home overnight is looked at again when it comes back to the
 * foreground.
 */

import { AppState, type AppStateStatus, type NativeEventSubscription } from 'react-native';

import { DAY_MS, tunisDay, tunisMsIntoDay } from '@/utils/tunisCalendar';

import { serverNow } from './serverClock';

/** A wake-up a little early (timer drift, a new server sample) looks again after this. */
const MIN_DELAY_MS = 1_000;

const listeners = new Set<() => void>();
let today = '';
let timer: ReturnType<typeof setTimeout> | null = null;
let appStateSubscription: NativeEventSubscription | null = null;

/** serverNow() is always a valid date, so the day is always known. */
const readToday = (): string => tunisDay(serverNow()) ?? today;

function msToNextDay(): number {
  const into = tunisMsIntoDay(serverNow()) ?? 0;
  return Math.max(DAY_MS - into, MIN_DELAY_MS);
}

function refresh(): void {
  const next = readToday();
  if (next === today) return;
  today = next;
  for (const listener of [...listeners]) listener();
}

function arm(): void {
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    refresh();
    if (listeners.size > 0) arm();
  }, msToNextDay());
}

function onAppStateChange(state: AppStateStatus): void {
  if (state !== 'active' || listeners.size === 0) return;
  refresh();
  // A timer armed before the phone slept may be due long after midnight.
  arm();
}

/** The current day key ("2026-10-29"). Read fresh while nothing is subscribed. */
export function getTunisToday(): string {
  if (listeners.size === 0) today = readToday();
  return today;
}

/** Calls `listener` whenever the Tunis day changes. Returns the unsubscribe. */
export function subscribeTunisToday(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    refresh();
    arm();
    appStateSubscription = AppState.addEventListener('change', onAppStateChange);
  }
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
  };
}
