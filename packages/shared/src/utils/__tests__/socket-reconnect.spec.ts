import {
  SOCKET_RECONNECT_BASE_MS,
  SOCKET_RECONNECT_MAX_MS,
  socketReconnectDelayMs,
} from '../socket-reconnect';

describe('socketReconnectDelayMs', () => {
  const top = (): number => 0.999999;

  it.each([
    [0, SOCKET_RECONNECT_BASE_MS],
    [1, 2 * SOCKET_RECONNECT_BASE_MS],
    [2, 4 * SOCKET_RECONNECT_BASE_MS],
    [4, 16 * SOCKET_RECONNECT_BASE_MS],
  ])('doubles the ceiling per attempt (attempt %i: up to %i ms)', (attempt, ceiling) => {
    expect(socketReconnectDelayMs(attempt, top)).toBe(Math.round(ceiling * 0.999999));
  });

  it.each([5, 20, 1_000, Number.MAX_SAFE_INTEGER])(
    'never waits longer than the cap (attempt %i)',
    attempt => {
      expect(socketReconnectDelayMs(attempt, top)).toBeLessThanOrEqual(SOCKET_RECONNECT_MAX_MS);
      expect(Number.isFinite(socketReconnectDelayMs(attempt, top))).toBe(true);
    },
  );

  it('spreads clients across the whole window (full jitter)', () => {
    expect(socketReconnectDelayMs(3, () => 0)).toBe(0);
    expect(socketReconnectDelayMs(3, () => 0.5)).toBe(4 * SOCKET_RECONNECT_BASE_MS);
  });

  it.each([
    ['a negative attempt', -3],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('treats %s as the first attempt', (_label, attempt) => {
    expect(socketReconnectDelayMs(attempt, top)).toBe(
      Math.round(SOCKET_RECONNECT_BASE_MS * 0.999999),
    );
  });

  it('draws its jitter from Math.random when no source is given, as both apps call it', () => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      expect(socketReconnectDelayMs(1)).toBe(SOCKET_RECONNECT_BASE_MS);
      expect(random).toHaveBeenCalledTimes(1);
    } finally {
      random.mockRestore();
    }
  });

  it('clamps a random source outside [0, 1)', () => {
    expect(socketReconnectDelayMs(0, () => -1)).toBe(0);
    expect(socketReconnectDelayMs(0, () => 7)).toBe(SOCKET_RECONNECT_BASE_MS);
  });
});
