/**
 * The clock behind OrderDetails' cancel countdown.
 *
 * It must: count down while the cancel window is open, take the button away
 * at the deadline exactly, close the report window when 24 h pass, and run no
 * timer at all when nothing can change. A screen that keeps a 15-second
 * interval alive for every order in history is the regression the last case
 * catches.
 */

import { act, renderHook } from '@testing-library/react-native';
import { ONLINE_CANCEL_WINDOW_MS, OrderStatus, PaymentStatus } from '@foodwaste/shared';

import { recordServerTime, resetServerClock } from '@/services/serverClock';

import { COUNTDOWN_TICK_MS, useOrderSupportState } from '../useOrderSupportState';
import { minutesLeft } from '../../utils/orderSupport';

import type { Order } from '../../types/order.types';

const mockFocusEffect = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (cb: () => void) => mockFocusEffect(cb),
}));

const NOW = new Date('2026-10-21T12:00:00.000Z').getTime();
const MIN = 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

const makeOrder = (overrides: Partial<Order>): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-1',
    status: OrderStatus.CONFIRMED,
    paymentStatus: PaymentStatus.PAID,
    paymentProvider: 'konnect',
    deliveryMode: 'pickup',
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: '',
      qrCode: '',
    },
    ...overrides,
  }) as Order;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockFocusEffect.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

/**
 * Advances in steps no longer than one tick, each in its own act(): the hook
 * re-arms its timer in an effect after every reading, as it does on a device,
 * and effects only flush when an act() ends.
 */
const advance = (ms: number) => {
  let remaining = ms;
  while (remaining > 0) {
    const step = Math.min(remaining, COUNTDOWN_TICK_MS);
    act(() => {
      jest.advanceTimersByTime(step);
    });
    remaining -= step;
  }
};

describe('while the cancel window is open', () => {
  // Paid 25 minutes ago: 5 minutes left.
  const order = makeOrder({ paidAt: iso(NOW - 25 * MIN) });

  it('counts the minutes down as time passes', () => {
    const { result } = renderHook(() => useOrderSupportState(order));
    const left = () => minutesLeft(result.current.state.cancelDeadline as Date, result.current.now);

    expect(left()).toBe(5);
    advance(2 * MIN);
    expect(left()).toBe(3);
  });

  it('closes the window at the deadline exactly, and stops ticking', () => {
    const { result } = renderHook(() => useOrderSupportState(order));

    advance(5 * MIN - 1);
    expect(result.current.state.cancelDeadline).not.toBeNull();

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current.state.cancelDeadline).toBeNull();
    expect(result.current.now.getTime()).toBe(NOW - 25 * MIN + ONLINE_CANCEL_WINDOW_MS);
    // A confirmed order has no report window either: nothing left to wait for.
    expect(jest.getTimerCount()).toBe(0);
  });

  it('re-reads the time every tick, not every millisecond', () => {
    const { result } = renderHook(() => useOrderSupportState(order));
    const first = result.current.now;

    act(() => {
      jest.advanceTimersByTime(COUNTDOWN_TICK_MS - 1);
    });
    expect(result.current.now).toBe(first);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current.now.getTime()).toBe(NOW + COUNTDOWN_TICK_MS);
  });
});

describe('the report window', () => {
  it('closes when 24 h after pickup pass, with no countdown ticking meanwhile', () => {
    const order = makeOrder({
      status: OrderStatus.PICKED_UP,
      pickedUpAt: iso(NOW - 23 * 60 * MIN),
    });
    const { result } = renderHook(() => useOrderSupportState(order));
    expect(result.current.state.issueReasons.length).toBeGreaterThan(0);

    const renders = result.current.now;
    act(() => {
      jest.advanceTimersByTime(30 * MIN);
    });
    // Nothing to show changed, so no re-read happened.
    expect(result.current.now).toBe(renders);

    act(() => {
      jest.advanceTimersByTime(30 * MIN);
    });
    expect(result.current.state.issueReasons).toEqual([]);
    expect(result.current.state.reportDeadline).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('with nothing that can change', () => {
  it.each([OrderStatus.CANCELLED, OrderStatus.REFUNDED, OrderStatus.PENDING_PAYMENT])(
    '%s runs no timer at all',
    status => {
      renderHook(() => useOrderSupportState(makeOrder({ status, paidAt: iso(NOW - MIN) })));
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('a cash order runs no timer', () => {
    renderHook(() =>
      useOrderSupportState(
        makeOrder({ paymentProvider: 'cash', paymentStatus: PaymentStatus.PENDING }),
      ),
    );
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('on screen focus', () => {
  it('re-reads the time when the screen comes back after a while', () => {
    const order = makeOrder({ status: OrderStatus.CANCELLED });
    const { result } = renderHook(() => useOrderSupportState(order));
    const onFocus = mockFocusEffect.mock.calls.at(-1)?.[0] as () => void;
    const before = result.current.now;

    act(() => {
      jest.setSystemTime(NOW + 10 * MIN);
      onFocus();
    });
    expect(result.current.now).not.toBe(before);
    expect(result.current.now.getTime()).toBe(NOW + 10 * MIN);
  });

  it('keeps the same reading for a focus right after mount (no extra render)', () => {
    const order = makeOrder({ status: OrderStatus.CANCELLED });
    const { result } = renderHook(() => useOrderSupportState(order));
    const onFocus = mockFocusEffect.mock.calls.at(-1)?.[0] as () => void;
    const before = result.current.now;

    act(() => {
      onFocus();
    });
    expect(result.current.now).toBe(before);
  });
});

describe('without a countdown (the report screen)', () => {
  // Paid 25 minutes ago (5 minutes of cancel window) and never collected, so
  // the report window is open too: the case where a countdown would tick.
  const order = makeOrder({ paidAt: iso(NOW - 25 * MIN), expiresAt: iso(NOW - 10 * MIN) });

  it('does not re-read every tick, only when a window closes', () => {
    const { result } = renderHook(() => useOrderSupportState(order, { countdown: false }));
    expect(result.current.state.cancelDeadline).not.toBeNull();
    expect(result.current.state.issueReasons.length).toBeGreaterThan(0);
    const first = result.current.now;

    act(() => {
      jest.advanceTimersByTime(COUNTDOWN_TICK_MS);
    });
    expect(result.current.now).toBe(first);

    // The cancel window's close is still a moment the answer changes.
    act(() => {
      jest.advanceTimersByTime(5 * MIN - COUNTDOWN_TICK_MS);
    });
    expect(result.current.state.cancelDeadline).toBeNull();
  });
});

describe('re-reading the time on demand', () => {
  it('re-reads the time on demand, so a late timer cannot leave a closed window open', () => {
    const order = makeOrder({
      status: OrderStatus.PICKED_UP,
      pickedUpAt: iso(NOW - 23 * 60 * MIN),
    });
    const { result } = renderHook(() => useOrderSupportState(order, { countdown: false }));
    expect(result.current.state.issueReasons.length).toBeGreaterThan(0);

    // The phone slept through the timer: the clock moved, no timer fired.
    act(() => {
      jest.setSystemTime(NOW + 2 * 60 * MIN);
    });
    expect(result.current.state.issueReasons.length).toBeGreaterThan(0);

    act(() => {
      result.current.refresh();
    });
    expect(result.current.state.issueReasons).toEqual([]);
  });
});

describe('while the order loads', () => {
  it('offers nothing and runs no timer', () => {
    const { result } = renderHook(() => useOrderSupportState(undefined));
    expect(result.current.state.issueReasons).toEqual([]);
    expect(result.current.state.cancelDeadline).toBeNull();
    expect(result.current.state.issueMayExist).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});

/**
 * Every reading is the server's time. The phone's clock is moved away from it
 * (fake timers), and the monotonic clock behind serverClock moves only with
 * real elapsed time (`elapse`), as on a device where the customer changes the
 * time in Settings.
 */
describe("by the server's clock, not the phone's", () => {
  const HOUR = 60 * MIN;
  let monotonic = 0;

  /** Real time passes: the monotonic clock and the timers move together. */
  const elapse = (ms: number) => {
    let remaining = ms;
    while (remaining > 0) {
      const step = Math.min(remaining, COUNTDOWN_TICK_MS);
      monotonic += step;
      act(() => {
        jest.advanceTimersByTime(step);
      });
      remaining -= step;
    }
  };

  /** The server says `serverMs`; the phone's clock reads NOW. */
  const serverSays = (serverMs: number) => {
    monotonic = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => monotonic);
    recordServerTime({ timestamp: iso(serverMs) });
  };

  afterEach(() => {
    resetServerClock();
    jest.restoreAllMocks();
  });

  it.each([
    ['ahead', HOUR],
    ['behind', -HOUR],
  ])(
    'counts down and closes the cancel window at the server deadline, phone clock an hour %s',
    (_label, phoneAhead) => {
      const server = NOW - phoneAhead;
      serverSays(server);
      // Paid 25 minutes ago by the server: 5 minutes left.
      const order = makeOrder({ paidAt: iso(server - 25 * MIN) });
      const { result } = renderHook(() => useOrderSupportState(order));
      const left = () =>
        minutesLeft(result.current.state.cancelDeadline as Date, result.current.now);

      expect(result.current.now.getTime()).toBe(server);
      expect(left()).toBe(5);

      // The countdown tick re-reads the time: still the server's.
      elapse(COUNTDOWN_TICK_MS);
      expect(result.current.now.getTime()).toBe(server + COUNTDOWN_TICK_MS);
      expect(left()).toBe(5);

      elapse(5 * MIN - COUNTDOWN_TICK_MS - 1);
      expect(result.current.state.cancelDeadline).not.toBeNull();

      monotonic += 1;
      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(result.current.state.cancelDeadline).toBeNull();
    },
  );

  it('a focus re-reads the server time, even after the phone clock was changed', () => {
    const server = NOW - 2 * HOUR;
    serverSays(server);
    const order = makeOrder({ status: OrderStatus.CANCELLED });
    const { result } = renderHook(() => useOrderSupportState(order));
    const onFocus = mockFocusEffect.mock.calls.at(-1)?.[0] as () => void;

    monotonic += 10 * MIN;
    act(() => {
      jest.setSystemTime(NOW + 5 * HOUR);
      onFocus();
    });
    expect(result.current.now.getTime()).toBe(server + 10 * MIN);
  });

  it('an on-demand re-read closes the report window by the server time, phone clock behind', () => {
    const server = NOW + 2 * HOUR;
    serverSays(server);
    // Collected 23 h 30 min ago by the server: 30 minutes left to report.
    const order = makeOrder({
      status: OrderStatus.PICKED_UP,
      pickedUpAt: iso(server - 23 * HOUR - 30 * MIN),
    });
    const { result } = renderHook(() => useOrderSupportState(order, { countdown: false }));
    expect(result.current.state.issueReasons.length).toBeGreaterThan(0);

    // The phone slept through the timer: 31 minutes passed, none fired.
    monotonic += 31 * MIN;
    act(() => {
      result.current.refresh();
    });
    expect(result.current.now.getTime()).toBe(server + 31 * MIN);
    expect(result.current.state.issueReasons).toEqual([]);
  });
});
