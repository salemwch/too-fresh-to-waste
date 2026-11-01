/**
 * DESIGN.md §15.3: a wait under 300 ms shows no loading state; from 300 ms it does.
 */

import { act, renderHook } from '@testing-library/react-native';

import { LOADING_STATE_DELAY_MS, useShowAfterDelay } from '../useShowAfterDelay';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const advance = (ms: number) =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });

describe('useShowAfterDelay', () => {
  it('is 300 ms, the DESIGN.md §15.3 window', () => {
    expect(LOADING_STATE_DELAY_MS).toBe(300);
  });

  it('shows nothing until the wait reaches 300 ms, then shows', () => {
    const { result } = renderHook(() => useShowAfterDelay(true));
    expect(result.current).toBe(false);

    advance(LOADING_STATE_DELAY_MS - 1);
    expect(result.current).toBe(false);

    advance(1);
    expect(result.current).toBe(true);
  });

  it('never shows when not waiting', () => {
    const { result } = renderHook(() => useShowAfterDelay(false));
    advance(LOADING_STATE_DELAY_MS * 10);
    expect(result.current).toBe(false);
  });

  it('a wait that ends inside the window never shows, even after it would have', () => {
    const { result, rerender } = renderHook(
      ({ waiting }: { waiting: boolean }) => useShowAfterDelay(waiting),
      { initialProps: { waiting: true } },
    );
    advance(LOADING_STATE_DELAY_MS - 50);
    rerender({ waiting: false });
    advance(LOADING_STATE_DELAY_MS);
    expect(result.current).toBe(false);
  });

  it('hides in the same render the wait ends, and a new wait starts its window again', () => {
    const { result, rerender } = renderHook(
      ({ waiting }: { waiting: boolean }) => useShowAfterDelay(waiting),
      { initialProps: { waiting: true } },
    );
    advance(LOADING_STATE_DELAY_MS);
    expect(result.current).toBe(true);

    rerender({ waiting: false });
    expect(result.current).toBe(false);

    rerender({ waiting: true });
    expect(result.current).toBe(false);
    advance(LOADING_STATE_DELAY_MS);
    expect(result.current).toBe(true);
  });

  it('honours a custom delay', () => {
    const { result } = renderHook(() => useShowAfterDelay(true, 1000));
    advance(999);
    expect(result.current).toBe(false);
    advance(1);
    expect(result.current).toBe(true);
  });
});
