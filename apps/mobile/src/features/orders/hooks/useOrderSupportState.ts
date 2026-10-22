/**
 * What the consumer can do about this order right now (cancel, report), kept
 * true as time passes.
 *
 * The time is re-read only when the answer can change: every
 * `COUNTDOWN_TICK_MS` while the cancel countdown shows, at the moment a window
 * closes, and when the screen regains focus. With no window open no timer runs
 * at all, and between readings nothing re-renders.
 *
 * Every reading is the server's time (`serverNow`), never the phone's: the
 * customer can set the phone's clock, and the server enforces these windows
 * by its own.
 *
 * One timeout at a time, re-armed after each reading, so a timer that fires a
 * little early simply schedules the rest. Long waits are chunked: a 24-hour
 * report window is re-checked hourly rather than held in one huge timer.
 */

import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { serverNow, serverNowMs } from '@/services/serverClock';

import { getOrderSupportState, nextSupportChange } from '../utils/orderSupport';

import type { Order } from '../types/order.types';
import type { OrderSupportState } from '../utils/orderSupport';

/** The countdown shows whole minutes; 15 s keeps it at most 15 s behind. */
export const COUNTDOWN_TICK_MS = 15 * 1000;

const MAX_TIMER_MS = 60 * 60 * 1000;

/** A focus within this long of the last reading keeps it: no extra render. */
const FOCUS_REFRESH_MS = 1000;

interface UseOrderSupportStateOptions {
  /**
   * Re-read the time every `COUNTDOWN_TICK_MS` while the cancel window is
   * open, for a minutes-left countdown. Off for a screen that shows no
   * countdown: it still re-reads at each window's close and on focus.
   */
  countdown?: boolean;
}

interface UseOrderSupportStateResult {
  state: OrderSupportState;
  now: Date;
  /**
   * Re-read the time now. For an action about to rely on a window being open
   * (submitting a report): a timer can fire late, for example after the app
   * was in the background.
   */
  refresh: () => void;
}

/** `order` may be undefined while it loads: nothing is offered, no timer runs. */
export function useOrderSupportState(
  order: Order | undefined,
  { countdown = true }: UseOrderSupportStateOptions = {},
): UseOrderSupportStateResult {
  const [now, setNow] = useState(serverNow);

  useFocusEffect(
    useCallback(() => {
      setNow(prev => (serverNowMs() - prev.getTime() < FOCUS_REFRESH_MS ? prev : serverNow()));
    }, []),
  );

  const refresh = useCallback(() => setNow(serverNow()), []);

  const state = useMemo(() => getOrderSupportState(order, now), [order, now]);
  const nextChangeAt = nextSupportChange(state);
  const tickMs = countdown && state.cancelDeadline !== null ? COUNTDOWN_TICK_MS : null;

  useEffect(() => {
    const current = now.getTime();
    const delays: number[] = [];
    if (tickMs !== null) delays.push(tickMs);
    if (nextChangeAt !== null && nextChangeAt > current) delays.push(nextChangeAt - current);
    if (delays.length === 0) return undefined;

    const timer = setTimeout(() => setNow(serverNow()), Math.min(MAX_TIMER_MS, ...delays));
    return () => clearTimeout(timer);
  }, [now, nextChangeAt, tickMs]);

  return { state, now, refresh };
}
