export const VOTING_COUNTER_ID = 'votingCycle';

/**
 * Hosts a prize image link may point at. `cdn.toofreshtoowaste.com` was listed
 * until 2026-11-23: a misspelling of a domain nobody registered, so whoever
 * bought it would have been trusted. We run no CDN of our own.
 */
export const CDN_IMAGE_PATTERN = /^https:\/\/(res\.cloudinary\.com|storage\.googleapis\.com)\//;

export const VOTING_ERROR_CODES = {
  BALLOT_NOT_OPEN: 'BALLOT_NOT_OPEN',
  BALLOT_CLOSED: 'BALLOT_CLOSED',
  NOT_ELIGIBLE: 'NOT_ELIGIBLE',
  ALREADY_VOTED: 'ALREADY_VOTED',
  INVALID_PRIZE: 'INVALID_PRIZE',
  NO_ACTIVE_CYCLE: 'NO_ACTIVE_CYCLE',
  FIELD_LOCKED_AFTER_ACTIVATION: 'FIELD_LOCKED_AFTER_ACTIVATION',
  VOTE_FIRST_TO_SEE_RESULTS: 'VOTE_FIRST_TO_SEE_RESULTS',
} as const;

export const VOTING_AUDIT_ACTIONS = {
  ACTIVATE: 'ACTIVATE',
  OPEN_BALLOT: 'OPEN_BALLOT',
  CLOSE_BALLOT: 'CLOSE_BALLOT',
  TALLY: 'TALLY',
  MANUAL_TALLY: 'MANUAL_TALLY',
  ARCHIVE: 'ARCHIVE',
  EXPIRE: 'EXPIRE',
  RETRY_SNAPSHOT: 'RETRY_SNAPSHOT',
  /** Auto mode started the next half-year (`SeasonRolloverService`). */
  AUTO_START: 'AUTO_START',
} as const;

/**
 * How often the eligibility list of an open vote is refreshed. The list no
 * longer decides who may vote (the vote counts the voter's bags itself); it
 * feeds `totalEligible`, so players who reach the minimum while voting is
 * open are added within this long.
 */
export const ELIGIBILITY_REFRESH_MS = 60 * 60 * 1000;

/**
 * How long a cycle may sit in TALLYING before the ballot-close cron finishes
 * the tally itself. A tally takes seconds; one older than this died between
 * TALLYING and the close (a crash, or a close transaction that failed), and
 * nothing else would ever pick it up.
 */
export const STUCK_TALLY_AFTER_MS = 10 * 60 * 1000;

/**
 * How many times the ballot-close cron finishes a stuck tally before it stops
 * and leaves it to an admin's manual tally. A tally that failed this often
 * fails for a reason a retry does not change; each attempt and its error are
 * stored on the season (`tallyAttempts`, `tallyLastError`) and logged.
 */
export const MAX_TALLY_ATTEMPTS = 5;

/** The job, on the notifications queue, that sends a closed season's winner pushes. */
export const SEASON_WINNER_NOTICE_JOB = 'season-winner-notice';

/**
 * A winner push not sent within this long after the close is dropped. Long
 * enough to outlast a weekend of push trouble (expired Firebase credentials,
 * Redis down) fixed on the next working day; short enough that "You won,
 * claim your prize now!" still announces news, not a season the winner has
 * long since seen settled on the prize screen.
 */
export const SEASON_WINNER_NOTICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long a fresh close is left to its own job before the sweep queues the
 * pushes again; the job normally runs within seconds of the commit.
 */
export const SEASON_WINNER_NOTICE_GRACE_MS = 5 * 60 * 1000;
