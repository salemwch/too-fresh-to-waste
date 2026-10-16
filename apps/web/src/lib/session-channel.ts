/**
 * Telling this browser's other tabs that the session changed.
 *
 * Cookies are shared by every tab, so when one tab's session ends (a refresh
 * that can never succeed, a disabled account, a sign-out) the others are
 * signed out too, but used to learn it only at their own next request: until
 * then they kept showing protected data and kept the merchant order socket
 * open. Now the tab that sees the change says so, and the others act at once.
 *
 * It also carries the "tokens refreshed" notice, which used to travel as a
 * timestamp in localStorage (`wfa_tokens_ts`): one channel for one job, and no
 * app state in storage.
 *
 * BroadcastChannel only: same-origin by definition, delivered to every other
 * tab and never back to the sender, and no storage written. Every browser the
 * web app targets has it. What it cannot reach (a tab that missed the message
 * while asleep or in the back/forward cache, a session ended on another
 * device) is caught by AuthProvider's back-in-view check, which also covers a
 * browser without it.
 *
 * Security: a message carries no token or personal data, only what happened
 * and why from a fixed list. Every incoming message is validated against that
 * list and anything else is ignored, so nothing on the channel can supply a
 * value this app does not already define.
 */

const CHANNEL_NAME = 'tftw:session';

/** Why a session ended; `SessionEndReason` in `./auth` is this type. */
const ENDED_REASONS = ['expired', 'suspended', 'signed-out'] as const;
export type BroadcastEndReason = (typeof ENDED_REASONS)[number];

export type SessionSignal =
  /** The session ended in another tab; end it here too. */
  | { type: 'ended'; reason: BroadcastEndReason }
  /** Someone signed in, in another tab; check the session here again. */
  | { type: 'started' }
  /** Another tab rotated the tokens; re-read the user here, softly. */
  | { type: 'refreshed' };

let channel: BroadcastChannel | null | undefined;

function openChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel =
    typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(CHANNEL_NAME)
      : null;
  return channel;
}

/** The message, if it is exactly one of ours; otherwise null. */
export function readSessionSignal(data: unknown): SessionSignal | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, reason } = data as { type?: unknown; reason?: unknown };
  if (type === 'started') return { type: 'started' };
  if (type === 'refreshed') return { type: 'refreshed' };
  if (type === 'ended') {
    const known = ENDED_REASONS.find(r => r === reason);
    return known ? { type: 'ended', reason: known } : null;
  }
  return null;
}

/** Tell the other tabs. A no-op where the browser cannot. */
export function announceSession(signal: SessionSignal): void {
  try {
    openChannel()?.postMessage(signal);
  } catch {
    // A closed channel (page unloading) must never break the caller.
  }
}

/** Listen to the other tabs. Returns the unsubscribe. */
export function onSessionSignal(handler: (signal: SessionSignal) => void): () => void {
  const open = openChannel();
  if (!open) return () => undefined;
  const listener = (event: MessageEvent) => {
    const signal = readSessionSignal(event.data);
    if (signal) handler(signal);
  };
  open.addEventListener('message', listener);
  return () => open.removeEventListener('message', listener);
}

/** Test seam: forget the channel so a test can install its own BroadcastChannel. */
export function resetSessionChannelForTests(): void {
  channel?.close();
  channel = undefined;
}
