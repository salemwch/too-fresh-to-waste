# Voting module

A season (`VotingCycle`, about six months) runs from DRAFT to a close. When the
community meets the season's bag goal a 48 hour ballot opens, eligible consumers
vote for one prize, and the tally elects the grand prize. The season's
leaderboard is frozen when it closes: the first `recipientCount` ranks whose
bags in the season reach its `minimumBags` (18 unless the admin sets another)
can claim the grand prize, every other ranked account gets the season discount.

Statuses (`CycleStatus`, `@foodwaste/shared`): `DRAFT`, `ACTIVE`, `BALLOT_OPEN`,
`TALLYING`, `COMPLETED`, `EXPIRED`, `ARCHIVED`. The season-keyed streak caps are
described in
[`.claude/work/streak-caps-per-season.md`](../../../../.claude/work/streak-caps-per-season.md).

## Routes

All under `JwtAuthGuard`. Controller: `voting.controller.ts`.

| Route                     | Guard / role                   | Service                         | Notes                                                                                                     |
| ------------------------- | ------------------------------ | ------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET voting/active`       | any signed-in user             | `VotingService.getActiveCycle`  | the live season, with the caller's own state                                                              |
| `POST voting/vote`        | throttle 5 per minute          | `VotingService.castVote`        | body `prizeId`; see Rules for the refusals                                                                |
| `GET voting/results`      | throttle 10 per minute         | `VotingService.getResults`      | optional `cycleId` query; 403 `VOTE_FIRST_TO_SEE_RESULTS`, 404 `NO_ACTIVE_CYCLE`                          |
| `GET voting/history`      | any signed-in user             | `VotingService.getHistory`      | past seasons                                                                                              |
| `GET voting/my-prize`     | `CONSUMER`                     | `VotingPrizeService.getMyPrize` | rank, discount percent, claim state of the claimable season                                               |
| `POST voting/claim-prize` | `CONSUMER`, throttle 5 per min | `VotingPrizeService.claimPrize` | grand prize; 400 `VOTING_NO_COMPLETED_CYCLE`, `VOTING_PRIZE_TOP_ONLY`, 409 `VOTING_PRIZE_ALREADY_CLAIMED` |

Admin, `voting-admin.controller.ts`, `JwtAuthGuard` + `RolesGuard`, roles
`ADMIN` and `MODERATOR`, prefix `voting/admin`:

| Route                            | Service                       | Notes                                                                                                                               |
| -------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET cycles`                     | `VotingService.listCycles`    | paged                                                                                                                               |
| `POST cycles`                    | `VotingService.createCycle`   | creates a draft                                                                                                                     |
| `PATCH cycles/:id`               | `VotingService.updateCycle`   | fields locked by status (400 `FIELD_LOCKED_AFTER_ACTIVATION`); 400 `VOTING_DISCOUNT_LOCKED_AFTER_CLAIM`, 409 `VOTING_CYCLE_CHANGED` |
| `DELETE cycles/:id`              | `VotingService.deleteCycle`   | 400 `VOTING_CYCLE_NOT_DRAFT` unless a draft                                                                                         |
| `POST cycles/:id/activate`       | `VotingService.activateCycle` | `DRAFT` only (400 `VOTING_CYCLE_NOT_DRAFT`); 409 `VOTING_CYCLE_EXISTS` when a live season exists; audit `ACTIVATE`                  |
| `POST cycles/:id/archive`        | `VotingService.archiveCycle`  | `COMPLETED` or `EXPIRED` only (400 `VOTING_CYCLE_INVALID_STATE`); audit `ARCHIVE`                                                   |
| `GET cycles/:id/stats`           | `VotingService.getCycleStats` |                                                                                                                                     |
| `POST cycles/:id/tally`          | `VotingService.manualTally`   | 400 `VOTING_CYCLE_INVALID_STATE` unless `TALLYING`; audit `MANUAL_TALLY`                                                            |
| `POST cycles/:id/retry-snapshot` | `VotingService.retrySnapshot` | 400 `VOTING_SNAPSHOT_RETRY_INVALID`                                                                                                 |
| `GET cycles/:id/winners`         | `VotingPrizeAdminService`     | the grand prize winners (`SeasonStandingsService.winners`)                                                                          |
| `GET prize-claims`               | `VotingPrizeAdminService`     | grand prize claims                                                                                                                  |
| `PATCH prize-claims/:id`         | `VotingPrizeAdminService`     | 404 `VOTING_CLAIM_NOT_FOUND`, 400 `VOTING_CLAIM_FINAL`                                                                              |

Unknown cycle ids answer 404 `VOTING_CYCLE_NOT_FOUND`. Route ids go through
`@ObjectIdParam` / `@ObjectIdQuery`.

## Data

| Collection (schema)          | Key fields and indexes                                                                                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VotingCycle`                | `cycleNumber` (unique), `status`, `isLive` (unique where true: one live season), prizes, `winner`, `winnerPrizeId` (sparse), `seasonBagTarget`, `seasonBagProgress`, `recipientCount`, `discountPercent`, `snapshotReady`, `ballotOpensAt` / `ballotClosesAt` |
| `Vote`                       | one per `(cycleId, userId)` (unique), `prizeId`, `pointsSnapshot`, `votedAt`                                                                                                                                                                                  |
| `VotingEligibility`          | snapshot taken when the ballot opens: unique `(cycleId, userId)`, `pointsSnapshot`                                                                                                                                                                            |
| `SeasonStanding`             | the frozen leaderboard: unique `(cycleId, userId)` and unique `(cycleId, rank)`, plus the winner-notice settlement fields                                                                                                                                     |
| `SeasonQualifyReminder`      | one last-week reminder per `(cycleId, userId)` (unique), `bagsToQualify`, `outcome`                                                                                                                                                                           |
| `VotingAuditLog`             | admin and cron transitions per cycle; TTL 2 years on `createdAt`                                                                                                                                                                                              |
| `voting_season_dates_lock`   | no schema: one lock document (`owner`, `lockedUntil`) held while a create or a date edit checks and writes                                                                                                                                                    |
| `Counter` (id `votingCycle`) | source of `cycleNumber`                                                                                                                                                                                                                                       |

Grand prize claims are `PrizeClaim` documents (`source: VOTING`), owned by the
prize-claim schema outside this module; a partial unique index there is what
stops a double claim.

## Jobs and events

| Job                                    | Schedule constant            | Lock (`CronLockName`)        | Does                                                                                           |
| -------------------------------------- | ---------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `VotingCron.checkCommunityGoal`        | `VOTING_COMMUNITY_GOAL`      | `VOTING_CYCLE_TRANSITION`    | goal met: open the ballot and snapshot eligibility; end date passed: expire                    |
| `VotingCron.checkBallotClose`          | `VOTING_BALLOT_CLOSE`        | `VOTING_TALLY`               | close and tally a ballot past `ballotClosesAt`; finish a tally stuck in `TALLYING` over 10 min |
| `VotingCron.retryFailedSnapshots`      | `VOTING_SNAPSHOT_RETRY`      | `VOTING_CLEANUP`             | retries the snapshot of a `BALLOT_OPEN` season with `snapshotReady` false                      |
| `SeasonWinnerNoticeSweepTask`          | `SEASON_WINNER_NOTICE_SWEEP` | `SEASON_WINNER_NOTICE_SWEEP` | queues again the winner pushes whose job was lost                                              |
| `SeasonLiveWinnersTask.refreshWinners` | `SEASON_LIVE_WINNERS`        | `SEASON_LIVE_WINNERS`        | stores who would win the live season's grand prize now in Redis (`season:live-winners:<id>`)   |
| `SeasonLiveWinnersTask.sendReminders`  | `SEASON_QUALIFY_REMINDER`    | `SEASON_QUALIFY_REMINDER`    | last week of a season: one push to each prize-rank player short of `minimumBags`               |

Queue: `SeasonWinnerNotifierService` adds a `season-winner-notice` job to the
`notifications` queue (`NOTIFICATION_QUEUE`); `SeasonWinnerNoticeProcessor`
handles it. The push goes through `NotificationService`, in the winner's
language. Enqueue failure never throws: the pushes stay owed in MongoDB.

## Rules

- **Goal before date** (`voting.cron.ts`): a season whose bag progress meets the
  target opens its ballot even when the check runs after the end date; only then
  is the end date tested for expiry. `expireCycle` re-checks the goal in the
  same write.
- **Bag progress** (`VotingService.incrementSeasonBagProgress`): counts only
  bags saved inside the season; with `once` it takes the order's claim in the
  same transaction, so a redelivered order counts nothing.
- **Vote** (`VotingService.castVote`), refusals in order: `NO_ACTIVE_CYCLE`
  (404), `SNAPSHOT_NOT_READY` (409), `BALLOT_NOT_OPEN` / `BALLOT_CLOSED` (400),
  `INVALID_PRIZE` (400), `NOT_ELIGIBLE` (403, no snapshot row), `ALREADY_VOTED`
  (409, also on E11000 from the unique index).
- **Close freezes first, then flips the status**
  (`SeasonStandingsService.closeSeason`): the leaderboard is staged in batches
  into `seasonstandingdrafts` under a lease on the cycle (`standingsFreeze`,
  taken over after `FREEZE_LEASE_MS` of silence, resumed from its last account,
  started over when older than the drafts' TTL allows), ranked from scratch into
  `seasonstandings` while the lease is renewed, and only then does one write,
  guarded on the lease, set the status, the winner and `standingsFrozenAt`. A
  retry or takeover never keeps rows of an earlier ranking. No transaction, so
  500k accounts fit; a reader never sees a half-frozen season as closed. Only
  accounts whose user is `ACTIVE` when ranked are ranked. A close that no longer
  applies (goal met during an expiry, end date moved later) clears its ranking
  and its freeze. Points are read per batch, not at one instant (a recorded
  trade-off). An expired season freezes its leaderboard too, since it still pays
  every ranked user a discount; expiry re-checks the goal and the end date.
- **Stuck tally** (`VotingCron`): counted from `tallyStartedAt`, at most
  `MAX_TALLY_ATTEMPTS` (5) cron attempts, each failure (or an attempt that
  closed nothing) stored in `tallyLastError` for the admin; after that only a
  manual tally moves it. A season whose freeze still writes is left alone.
- **Season dates** (`VotingService.assertSeasonDates`): dates are instants; a
  season runs from `cycleStartDate` up to, not including, `cycleEndDate` (the
  form sends a picked day as its midnight UTC, so the end day itself is not in
  the season). An end on or before the start is
  `VOTING_SEASON_ENDS_BEFORE_START`, a changed start before today (UTC)
  `VOTING_SEASON_STARTS_IN_PAST`, and a range that starts before another season
  ends (its end date, or its early close `standingsFrozenAt`) and ends after it
  starts `VOTING_SEASON_OVERLAPS`; a season may start on the day picked as the
  previous one's end (all 400, on create and on a date edit). Creates and date
  edits take one lock (`voting_season_dates_lock`), so two at once cannot both
  pass the overlap check.
- **Claims from an account no longer active**: a claim of a frozen season (grand
  prize or discount) answers 403 `ACCOUNT_INACTIVE` unless the user is `ACTIVE`
  and the loyalty account is on; a restored account can claim.
- **Who wins**: the vote elects the prize, the frozen leaderboard decides who
  gets it (`voting-prize.service.ts`, `season-standings.service.ts`). Owner,
  2026-10-26: a player whose bags in the season (order rows of `pointsHistory`
  from `cycleStartDate` to the close, `bagCount` defaulting to 1) are short of
  `minimumBags` keeps their rank and discount and is passed over; the prize goes
  to the next qualified rank, and fewer qualified players than slots means fewer
  winners. `SeasonStandingsService.winners` is the one computation: the close
  stores its result (`grandPrizeWinnerIds`, not selected by default) and marks
  those rows owed the push; the claim, the claim status, `my-prize` and the
  admin winners list read it. A season created without `minimumBags` stores 18
  (`DEFAULT_SEASON_MINIMUM_BAGS`).
- **Live race** (`season-progress.service.ts`, owner 2026-10-26, concept D):
  `GET /loyalty/season-progress` gives the caller their season bags against the
  bar, their rank, and whether they would win now (`prizeNow`) or once qualified
  (`winsOnceQualified`: fewer winners than slots, or the last winner ranks below
  them). Leaderboard rows carry `prizeNow`. Who would win is `winners` on the
  live season, computed by the cron every 5 minutes, never on a request (about
  30 s at 475k accounts when few qualify); stored with the rule it was computed
  under, and read as unknown once the admin changes the bar, the slots or the
  dates. No other player's bag count is ever sent. The one-time "spot locked in"
  sheet is `LoyaltyAccount.seasonLockedInSeenCycleId`.
- **Bags short** (`PrizeClaimService.getClaimStatus`): `bagsShort` is set only
  when the bags alone kept a ranked player from an elected grand prize.
- **Qualify reminder** (`season-qualify-reminder.service.ts`): at most one per
  player per season, the row written before the push.
- **One claimable season** (`utils/claimable-season.util.ts`): the latest closed
  season (`COMPLETED`, `EXPIRED`, `ARCHIVED`), read by both the grand prize and
  the discount. A season without a grand prize (`winnerPrizeId` unset) answers
  "not a winner"; no older season stands in.
- **Discount percent freeze** (`VotingService.updateCycle`): refused once a
  discount claim exists for the season's `cycleNumber`.
- **Winner pushes** (`season-winner-notifier.service.ts`): owed only once the
  season is closed; a push still owed `SEASON_WINNER_NOTICE_WINDOW_MS` (7 days)
  after the close (`standingsFrozenAt`) is dropped; a failure no retry can
  change settles the winner with `winnerNoticeOutcome`. `PUSH_UNAVAILABLE` is
  retried within the window; each sweep of a season pushes its
  `winnerNoticeNextSweepAt` back (`nextSweepAt`), and the sweep takes the most
  overdue first, so seasons that always fail never block the others.
- Constants: `voting.constants.ts` (`BALLOT_DURATION_MS` 48 h,
  `STUCK_TALLY_AFTER_MS` 10 min, `SEASON_WINNER_NOTICE_GRACE_MS` 5 min).

## Configuration

- `ADMIN_NOTIFICATION_EMAILS` (comma separated): who is mailed when a grand
  prize is claimed (`VotingPrizeService.notifyAdmins`); a missing value or a
  mail failure never fails the claim.

## Tests

- `__tests__/voting.service.spec.ts`, `voting.service.extended.spec.ts`,
  `voting.controller.spec.ts`, `voting.cron.spec.ts`, `voting.dto.spec.ts`
- `services/voting-prize.service.spec.ts`
- Real MongoDB: `__tests__/season-standings.integration.spec.ts`,
  `season-goal-expiry.integration.spec.ts`,
  `season-discount-percent.integration.spec.ts`,
  `season-field-locks.integration.spec.ts`,
  `season-winner-notice.integration.spec.ts`,
  `season-progress.integration.spec.ts`
