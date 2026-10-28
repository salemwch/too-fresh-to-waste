/**
 * Checkout's motion (DESIGN.md §19-E44, §8.3): each entrance plays once per
 * appearance, a choice pops only when the user makes it, and reduced motion
 * shows the final state with nothing started.
 */

import { renderHook } from '@testing-library/react-native';
import { Animated } from 'react-native';

import { useChoicePop, useEntrance } from '../useCheckoutMotion';

type Started = { start: jest.Mock; stop: jest.Mock };

const fakeAnimation = (): Animated.CompositeAnimation & Started =>
  ({ start: jest.fn(), stop: jest.fn(), reset: jest.fn() }) as never;

const read = (value: Animated.Value): number =>
  (value as unknown as { __getValue: () => number }).__getValue();

let spring: jest.SpyInstance;
let timing: jest.SpyInstance;
let parallel: jest.SpyInstance;

beforeEach(() => {
  spring = jest.spyOn(Animated, 'spring').mockImplementation(() => fakeAnimation());
  timing = jest.spyOn(Animated, 'timing').mockImplementation(() => fakeAnimation());
  parallel = jest.spyOn(Animated, 'parallel').mockImplementation(() => fakeAnimation());
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('useEntrance', () => {
  it('rests in place and starts nothing while there is nothing to show', () => {
    const { result } = renderHook(() => useEntrance(false, false));

    expect(read(result.current)).toBe(1);
    expect(spring).not.toHaveBeenCalled();
  });

  it('starts from 0 and springs in once when it appears', () => {
    const { result, rerender } = renderHook(
      ({ play }: { play: boolean }) => useEntrance(play, false),
      {
        initialProps: { play: true },
      },
    );

    expect(read(result.current)).toBe(0);
    expect(spring).toHaveBeenCalledTimes(1);
    // Built and started: a spring that is never started leaves the bag unseen.
    expect((spring.mock.results[0]?.value as Started).start).toHaveBeenCalledTimes(1);
    expect(spring.mock.calls[0]?.[1]).toMatchObject({ toValue: 1, useNativeDriver: true });

    rerender({ play: true });
    expect(spring).toHaveBeenCalledTimes(1);
  });

  it('plays again when the thing leaves and comes back', () => {
    const { rerender } = renderHook(({ play }: { play: boolean }) => useEntrance(play, false), {
      initialProps: { play: true },
    });
    const first = spring.mock.results[0]?.value as Started;
    expect(first.start).toHaveBeenCalledTimes(1);
    // Finished, as the native driver reports it.
    first.start.mock.calls[0][0]({ finished: true });

    rerender({ play: false });
    rerender({ play: true });

    expect(spring).toHaveBeenCalledTimes(2);
  });

  it('uses the decelerating timing curve when asked', () => {
    renderHook(() => useEntrance(true, false, 'timing'));

    expect(spring).not.toHaveBeenCalled();
    expect(timing).toHaveBeenCalledTimes(1);
    expect((timing.mock.results[0]?.value as Started).start).toHaveBeenCalledTimes(1);
    expect(timing.mock.calls[0]?.[1]).toMatchObject({ toValue: 1, useNativeDriver: true });
  });

  it('shows the final state and starts nothing with reduced motion', () => {
    const { result } = renderHook(() => useEntrance(true, true));

    expect(read(result.current)).toBe(1);
    expect(spring).not.toHaveBeenCalled();
    expect(timing).not.toHaveBeenCalled();
  });

  it('does not replay what was shown in place when reduced motion is turned off', () => {
    const { rerender } = renderHook(
      ({ reduce }: { reduce: boolean }) => useEntrance(true, reduce),
      { initialProps: { reduce: true } },
    );

    rerender({ reduce: false });

    expect(spring).not.toHaveBeenCalled();
  });

  it('stops an entrance still running when the screen goes', () => {
    const { unmount } = renderHook(() => useEntrance(true, false));
    const running = spring.mock.results[0]?.value as Started;

    unmount();

    expect(running.stop).toHaveBeenCalledTimes(1);
  });
});

describe('useChoicePop', () => {
  it('does not pop a choice that was already made when the screen opened', () => {
    const { result } = renderHook(() => useChoicePop(true, false));

    expect(parallel).not.toHaveBeenCalled();
    expect(read(result.current.scale)).toBe(1);
    expect(read(result.current.reaction)).toBe(0);
  });

  it('pops once when the user chooses it', () => {
    const { result, rerender } = renderHook(
      ({ selected }: { selected: boolean }) => useChoicePop(selected, false),
      {
        initialProps: { selected: false },
      },
    );

    rerender({ selected: true });

    expect(parallel).toHaveBeenCalledTimes(1);
    expect((parallel.mock.results[0]?.value as Started).start).toHaveBeenCalledTimes(1);
    expect(read(result.current.scale)).toBe(0.94);

    rerender({ selected: true });
    expect(parallel).toHaveBeenCalledTimes(1);
  });

  it('does not pop the choice the user moved away from', () => {
    const { rerender } = renderHook(
      ({ selected }: { selected: boolean }) => useChoicePop(selected, false),
      {
        initialProps: { selected: true },
      },
    );

    rerender({ selected: false });

    expect(parallel).not.toHaveBeenCalled();
  });

  it('stays at rest with reduced motion', () => {
    const { result, rerender } = renderHook(
      ({ selected }: { selected: boolean }) => useChoicePop(selected, true),
      {
        initialProps: { selected: false },
      },
    );

    rerender({ selected: true });

    expect(parallel).not.toHaveBeenCalled();
    expect(read(result.current.scale)).toBe(1);
  });
});
