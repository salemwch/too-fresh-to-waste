/**
 * tunisDayClock - the one clock every day-dependent label and list reads. A
 * card that says "Tomorrow" at 23:59 must say "Today" at 00:00 Tunis time with
 * the screen still open, and after a night in the background.
 *
 * Each test reads the day before subscribing, as `useSyncExternalStore` does
 * (snapshot in render, subscription after), so no test inherits the last
 * one's day.
 */

import { AppState } from 'react-native';

import { getTunisToday, subscribeTunisToday } from '../tunisDayClock';

// The server's clock is the phone's plus this; 0 unless a test says otherwise.
let mockSkewMs = 0;
jest.mock('../serverClock', () => ({
  serverNow: () => new Date(Date.now() + mockSkewMs),
}));

const HOUR = 3_600_000;
// 10:00 on 28 Oct in Tunis (UTC+1 all year): 14 hours to midnight.
const MORNING = new Date('2026-10-28T09:00:00.000Z');

let appStateHandlers: Array<(state: string) => void> = [];
let removeAppState: jest.Mock;
const unsubscribes: Array<() => void> = [];

const subscribe = (listener: () => void): (() => void) => {
  getTunisToday();
  const unsubscribe = subscribeTunisToday(listener);
  unsubscribes.push(unsubscribe);
  return unsubscribe;
};

const emitAppState = (state: string): void => {
  for (const handler of appStateHandlers) handler(state);
};

beforeEach(() => {
  mockSkewMs = 0;
  jest.useFakeTimers();
  jest.setSystemTime(MORNING);
  appStateHandlers = [];
  removeAppState = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
    appStateHandlers.push(handler as (state: string) => void);
    return { remove: removeAppState } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the day', () => {
  it('is the Tunis day by the server clock, read fresh while nothing listens', () => {
    expect(getTunisToday()).toBe('2026-10-28');

    jest.setSystemTime(new Date('2026-10-28T23:30:00.000Z')); // 00:30 on the 29th in Tunis
    expect(getTunisToday()).toBe('2026-10-29');
  });

  it("follows the server, not the phone: the server's midnight decides", () => {
    jest.setSystemTime(new Date('2026-10-28T22:30:00.000Z')); // 23:30 in Tunis on the phone
    mockSkewMs = HOUR; // the server is already at 00:30

    expect(getTunisToday()).toBe('2026-10-29');
  });
});

describe('a screen left open', () => {
  it('hears nothing while the day lasts', () => {
    const listener = jest.fn();
    subscribe(listener);

    jest.advanceTimersByTime(14 * HOUR - 1_000); // 23:59:59 in Tunis

    expect(listener).not.toHaveBeenCalled();
    expect(getTunisToday()).toBe('2026-10-28');
  });

  it('hears the day change once, at Tunis midnight', () => {
    const listener = jest.fn();
    subscribe(listener);

    jest.advanceTimersByTime(14 * HOUR);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(getTunisToday()).toBe('2026-10-29');

    jest.advanceTimersByTime(23 * HOUR);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps moving on, one call a day', () => {
    const listener = jest.fn();
    subscribe(listener);

    jest.advanceTimersByTime(14 * HOUR + 2 * 24 * HOUR);

    expect(listener).toHaveBeenCalledTimes(3);
    expect(getTunisToday()).toBe('2026-10-31');
  });

  it("wakes at the server's midnight when the phone clock is behind", () => {
    jest.setSystemTime(new Date('2026-10-28T22:00:00.000Z')); // 23:00 on the phone
    mockSkewMs = HOUR / 2; // 23:30 on the server
    const listener = jest.fn();
    subscribe(listener);

    jest.advanceTimersByTime(HOUR / 2);

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('back from the background', () => {
  it('hears a day that changed while the app slept, when it becomes active', () => {
    const listener = jest.fn();
    subscribe(listener);

    // No timer ran: the phone slept through the night.
    jest.setSystemTime(new Date('2026-10-29T07:00:00.000Z'));
    emitAppState('active');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(getTunisToday()).toBe('2026-10-29');
  });

  it('hears nothing new on a second wake the same day', () => {
    const listener = jest.fn();
    subscribe(listener);
    jest.setSystemTime(new Date('2026-10-29T07:00:00.000Z'));

    emitAppState('active');
    emitAppState('active');

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each(['background', 'inactive'])('ignores %s', state => {
    const listener = jest.fn();
    subscribe(listener);
    jest.setSystemTime(new Date('2026-10-29T07:00:00.000Z'));

    emitAppState(state);

    expect(listener).not.toHaveBeenCalled();
  });

  it('re-arms for the next midnight from the moment it woke', () => {
    const listener = jest.fn();
    subscribe(listener);
    jest.setSystemTime(new Date('2026-10-29T07:00:00.000Z')); // 08:00 on the 29th
    emitAppState('active');

    jest.advanceTimersByTime(16 * HOUR); // 00:00 on the 30th

    expect(listener).toHaveBeenCalledTimes(2);
    expect(getTunisToday()).toBe('2026-10-30');
  });
});

describe('resources', () => {
  it('runs one timer and one AppState listener for every reader', () => {
    subscribe(jest.fn());
    subscribe(jest.fn());
    subscribe(jest.fn());

    expect(jest.getTimerCount()).toBe(1);
    expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
  });

  it('tells every reader about the new day', () => {
    const first = jest.fn();
    const second = jest.fn();
    subscribe(first);
    subscribe(second);

    jest.advanceTimersByTime(14 * HOUR);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('stops the timer and the AppState listener when the last reader leaves', () => {
    const first = subscribe(jest.fn());
    const second = subscribe(jest.fn());

    first();
    expect(jest.getTimerCount()).toBe(1);
    expect(removeAppState).not.toHaveBeenCalled();

    second();
    expect(jest.getTimerCount()).toBe(0);
    expect(removeAppState).toHaveBeenCalledTimes(1);
  });

  it('lets a reader leave twice without stopping the clock for the others', () => {
    const leaving = subscribe(jest.fn());
    const staying = jest.fn();
    subscribe(staying);

    leaving();
    leaving();
    jest.advanceTimersByTime(14 * HOUR);

    expect(staying).toHaveBeenCalledTimes(1);
    expect(removeAppState).not.toHaveBeenCalled();
  });

  it('leaves no timer behind when the last reader leaves on the new day', () => {
    const unsubscribe = subscribe(() => unsubscribe());

    jest.advanceTimersByTime(14 * HOUR);

    expect(jest.getTimerCount()).toBe(0);
  });
});
