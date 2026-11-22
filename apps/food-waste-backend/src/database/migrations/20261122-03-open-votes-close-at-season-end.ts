import type { Migration } from './migration';

const COLLECTION = 'votingcycles';

/**
 * Voting stays open until the season ends (owner, 2026-11-18): a season
 * whose vote opened before this release closes at its own end date, not 48 h
 * after it opened (owner, 2026-11-22: seasons stored before keep their
 * dates, and their vote closes at their end). `openBallot` writes
 * `ballotClosesAt = cycleEndDate` for every vote opened from now on; this
 * moves the ones already open. Only `BALLOT_OPEN`: a closed vote is history.
 *
 * A vote that opened after its season's end date (a target met in a late
 * check) gets an instant already past, so the next close cron tallies it,
 * as one opened today would be. Compare-and-set on the status, so a season
 * the close cron took meanwhile is left alone. Idempotent: a rerun matches
 * nothing. At most one season is live, so no batching.
 *
 * Expand/contract: the version serving during the deploy refuses votes from
 * `ballotClosesAt` and closes at it as before; it only reads a later (or
 * earlier) instant.
 */
export const openVotesCloseAtSeasonEnd: Migration = {
  id: '20261122-03-open-votes-close-at-season-end',
  description:
    'Set ballotClosesAt to cycleEndDate on every voting cycle whose vote is open (votingcycles)',
  async up({ db, log }) {
    const result = await db.collection(COLLECTION).updateMany(
      {
        status: 'BALLOT_OPEN',
        cycleEndDate: { $type: 'date' },
        $expr: { $ne: ['$ballotClosesAt', '$cycleEndDate'] },
      },
      [{ $set: { ballotClosesAt: '$cycleEndDate' } }],
    );
    log(`${COLLECTION}: ${result.modifiedCount} open vote(s) now close at their season end`);
  },
};
