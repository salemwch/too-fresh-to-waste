/**
 * Reconnecting after the server closed a socket.
 *
 * Socket.IO clients retry a dropped transport on their own, but not a
 * disconnect the server initiated (`io server disconnect`): that one is
 * final unless the client reconnects itself. The server closes a socket when
 * its session ended, when its token needs replacing, or when it never
 * authenticated, and announces which just before (SOCKET_CLOSE_CODES). Web and
 * mobile both decide from that announcement, with this delay.
 */

/** First retry delay, and the ceiling every later one is capped at. */
export const SOCKET_RECONNECT_BASE_MS = 1_000;
export const SOCKET_RECONNECT_MAX_MS = 30_000;

/**
 * Delay before reconnect attempt `attempt` (0 for the first): exponential from
 * SOCKET_RECONNECT_BASE_MS, capped at SOCKET_RECONNECT_MAX_MS, with full
 * jitter, so that the clients of one server restart do not all return in the
 * same instant. `random` is injectable for tests and must return [0, 1).
 */
export function socketReconnectDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const step = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  // 2 ** 15 already exceeds the cap; bounding the exponent keeps it finite.
  const ceiling = Math.min(
    SOCKET_RECONNECT_MAX_MS,
    SOCKET_RECONNECT_BASE_MS * 2 ** Math.min(step, 15),
  );
  const fraction = Math.min(Math.max(random(), 0), 1);
  return Math.round(ceiling * fraction);
}
