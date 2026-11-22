import { ballotCloseInstant } from '@foodwaste/shared';
import { useEffect, useMemo, useState } from 'react';

/** setTimeout's longest delay (about 24.8 days); a longer wait is taken in steps. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Has voting closed, by the clock? The server refuses votes from
 * `ballotClosesAt` (the season's end when the season carries none), while the
 * job that moves the season to TALLYING runs on a schedule, so the stored
 * status can still read BALLOT_OPEN for a while. A refetch that returns the
 * same season does not re-render the card, so a timer re-renders it at the
 * close instant.
 */
export function useBallotClosed(
  ballotClosesAt: string | null | undefined,
  cycleEndDate: string | null | undefined,
): boolean {
  const closeAt = useMemo(
    () => ballotCloseInstant({ ballotClosesAt, cycleEndDate })?.getTime() ?? null,
    [ballotClosesAt, cycleEndDate],
  );
  // Bumped by the timer: a render that reads the clock again.
  const [tick, setTick] = useState(0);
  // From the close instant itself, as the server (`hasBallotClosed` in `packages/shared`).
  const closed = closeAt !== null && Date.now() >= closeAt;

  useEffect(() => {
    if (closeAt === null || closed) return undefined;
    const timer = setTimeout(
      () => setTick(n => n + 1),
      Math.min(Math.max(closeAt - Date.now(), 0), MAX_TIMEOUT_MS),
    );
    return () => clearTimeout(timer);
  }, [closeAt, closed, tick]);

  return closed;
}
