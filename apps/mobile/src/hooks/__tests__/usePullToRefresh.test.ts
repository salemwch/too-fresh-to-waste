import { act, renderHook } from '@testing-library/react-native';

import { usePullToRefresh } from '../usePullToRefresh';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('usePullToRefresh', () => {
  it('is not refreshing until the user pulls', () => {
    const { result } = renderHook(() => usePullToRefresh(jest.fn()));
    expect(result.current.refreshing).toBe(false);
  });

  it.each([
    ['succeeds', (d: ReturnType<typeof deferred>) => d.resolve()],
    ['fails', (d: ReturnType<typeof deferred>) => d.reject(new Error('offline'))],
  ])('spins from the pull until the refresh %s', async (_, settle) => {
    const d = deferred();
    const refresh = jest.fn(() => d.promise);
    const { result } = renderHook(() => usePullToRefresh(refresh));

    act(() => result.current.onRefresh());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(result.current.refreshing).toBe(true);

    await act(async () => settle(d));
    expect(result.current.refreshing).toBe(false);
  });

  it('stops at once when the refresh returns nothing', async () => {
    const { result } = renderHook(() => usePullToRefresh(() => undefined));
    await act(async () => result.current.onRefresh());
    expect(result.current.refreshing).toBe(false);
  });

  it('stops, and does not throw, when the refresh throws synchronously', async () => {
    const { result } = renderHook(() =>
      usePullToRefresh(() => {
        throw new Error('boom');
      }),
    );
    await act(async () => result.current.onRefresh());
    expect(result.current.refreshing).toBe(false);
  });

  it('keeps onRefresh stable while refresh is', () => {
    const refresh = jest.fn();
    const { result, rerender } = renderHook(() => usePullToRefresh(refresh));
    const first = result.current.onRefresh;
    rerender({});
    expect(result.current.onRefresh).toBe(first);
  });
});
