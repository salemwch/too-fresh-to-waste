import { act, renderHook } from '@testing-library/react';

import { useDebouncedValue } from '../use-debounced-value';

describe('useDebouncedValue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const render = (initial: string) =>
    renderHook(({ value }: { value: string }) => useDebouncedValue(value, 400), {
      initialProps: { value: initial },
    });

  it('returns the first value at once, with no wait', () => {
    const { result } = render('a');
    expect(result.current).toBe('a');
  });

  it('moves to a new value only once it has stopped changing for the delay', () => {
    const { result, rerender } = render('a');
    rerender({ value: 'ab' });
    act(() => jest.advanceTimersByTime(399));
    expect(result.current).toBe('a');
    act(() => jest.advanceTimersByTime(1));
    expect(result.current).toBe('ab');
  });

  it('restarts the wait on every change, so a burst of keystrokes settles once, on the last', () => {
    const { result, rerender } = render('a');
    rerender({ value: 'ab' });
    act(() => jest.advanceTimersByTime(300));
    rerender({ value: 'abc' });
    act(() => jest.advanceTimersByTime(300));
    expect(result.current).toBe('a');
    act(() => jest.advanceTimersByTime(100));
    expect(result.current).toBe('abc');
  });

  it('settles on nothing after unmount (the timer is cleared)', () => {
    const { rerender, unmount } = render('a');
    rerender({ value: 'ab' });
    unmount();
    expect(() => act(() => jest.advanceTimersByTime(1000))).not.toThrow();
    expect(jest.getTimerCount()).toBe(0);
  });
});
