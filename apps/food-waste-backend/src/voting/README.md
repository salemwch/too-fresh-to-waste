# Voting module

A season (`VotingCycle`) is a half-year: 1 January or 1 July, 00:00
Africa/Tunis, to the next one (owner, 2026-11-18). It runs from DRAFT to a
close. When the community meets the season's bag goal voting opens and stays
open until the season ends; every player with the season's minimum bags votes
once, one vote each, and the tally elects the grand prize. The season's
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
| `POST cycles`                    | `VotingService.createCycle`   | creates a draft; `autoNextSeason` (default true)                                                                                    |
| `PATCH cycles/:id`               | `VotingService.updateCycle`   | fields locked by status (400 `FIELD_LOCKED_AFTER_ACTIVATION`); 400 `VOTING_DISCOUNT_LOCKED_AFTER_CLAIM`, 409 `VOTING_CYCLE_CHANGED` |
| `DELETE cycles/:id`              | `VotingService.deleteCycle`   | 400 `VOTING_CYCLE_NOT_DRAFT` unless a draft                                                                                         |
| `POST cycles/:id/activate`       | `VotingService.activateCycle` | `DRAFT` only (400 `VOTING_CYCLE_NOT_DRAFT`); 409 `VOTING_CYCLE_EXISTS` when live; 400 `VOTING_SEASON_OVERLAPS`; audit `ACTIVATE`    |
| `POST cycles/:id/archive`        | `VotingService.archiveCycle`  | `COMPLETED` or `EXPIRED` only (400 `VOTING_CYCLE_INVALID_STATE`); audit `ARCHIVE`                                                   |
| `GET cycles/:id/stats`           | `VotingService.getCycleStats` |                                                                                                                                     |
| `POST cycles/:id/tally`          | `VotingService.manualTally`   | 400 `VOTING_CYCLE_INVALID_STATE` unless `TALLYING`; audit `MANUAL_TALLY`                                                            |
| `POST cycles/:id/retry-snapshot` | `VotingService.retrySnapshot` | 400 `VOTING_SNAPSHOT_RETRY_INVALID`                                                                                                 |
| `GET cycles/:id/winners`         | `VotingPrizeAdminService`     | the grand prize winners (`SeasonStandingsService.winners`)                                                                          |
| `GET prize-claims`               | `VotingPrizeAdminService`     | grand prize claims                                                                                                                  |
| `PATCH prize-claims/:id`         | `VotingPrizeAdminService`     | 404 `VOTING_CLAIM_NOT_FOUND`, 400 `VOTING_CLAIM_FINAL`                                                                              |

Prize pictures, `prize-image-admin.controller.ts`, same guards and roles:
`POST voting/admin/prize-images` takes one `image` (JPEG, PNG, WebP or GIF),
stores it in our public Supabase bucket under `prizes/` resized to
`IMAGE_PRESETS.prize` (400 px, WebP) and answers `{ url }`. Multer stops reading
the body past 10 MB (`PrizeImageUploadInterceptor`), so an oversized upload is
never held in memory; the storage service still checks
`SUPABASE_MAX_FILE_SIZE_MB`, and both answer 400 `FILE_TOO_LARGE` naming the
smaller of the two limits. Refusals: 400 `FILE_REQUIRED`, `FILE_EMPTY`,
`FILE_TOO_LARGE`, `FILE_TYPE_NOT_ALLOWED`, `FILE_TYPE_UNKNOWN`,
`FILE_TYPE_MISMATCH`, `FILE_UPLOAD_UNREADABLE` (any other multer refusal: a file
in another field, a second file, a malformed body); 500
`IMAGE_PROCESSING_FAILED`, `STORAGE_UNAVAILABLE`, `FILE_UPLOAD_FAILED`.
`GET /voting/admin/prize-images/settings` answers our storage's public URL
prefix and the upload limit in MB, which the admin form shows and checks.

A new or changed prize `imageUrl` is accepted only when it is a public object of
our own project and bucket (`assertPrizeImageLinks` in the season write, over
`isOwnPublicStorageUrl`, `common/utils/own-public-storage-url.ts`, which builds
the prefix as supabase-js `getPublicUrl` does); any other link is 400
`VALIDATION_FAILED` with `VALIDATION_FORMAT` on `prizes.<i>.imageUrl`. A link
the season already holds is accepted as resent, so a legacy link does not block
an edit of the season's other fields. Auto mode copies a prize image into the
next season only when it is ours: a legacy one (Cloudinary) is left behind and
the prize shows its fallback.

A picture a season write replaces or removes (or a deleted draft held) is
deleted from storage after the write, once no season holds it; only our objects
under `prizes/` are ever deleted, and a failed delete is logged. A daily sweep
(`PrizeImageSweepTask`, 04:23:40 UTC) deletes `prizes/` objects older than a
week (`PRIZE_IMAGE_UNUSED_GRACE_MS`) that no season holds (uploaded and never
saved, or a failed delete). A week, so a season form left open for a few days
keeps the picture it uploaded until it is saved.

Unknown cycle ids answer 404 `VOTING_CYCLE_NOT_FOUND`. Route ids go through
`@ObjectIdParam` / `@ObjectIdQuery`.

## Data

| Collection (schema)          | Key fields and indexes                                                                                                                                                                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VotingCycle`                | `cycleNumber` (unique), `status`, `isLive` (unique where true: one live season), prizes, `winner`, `winnerPrizeId` (sparse), `seasonBagTarget`, `seasonBagProgress`, `recipientCount`, `discountPercent`, `autoNextSeason`, `snapshotReady`, `eligibilityRefreshedAt`, `ballotOpensAt` / `ballotClosesAt` |
| `Vote`                       | one per `(cycleId, userId)` (unique), `prizeId`, `votedAt`; `pointsSnapshot` 0 on new votes (no weight)                                                                                                                                                                                                   |
| `VotingEligibility`          | who has the minimum, for `totalEligible` only: written when voting opens, refreshed hourly, each voter's row at the vote; unique `(cycleId, userId)`                                                                                                                                                      |
| `SeasonStanding`             | the frozen leaderboard: unique `(cycleId, userId)` and unique `(cycleId, rank)`, plus the winner-notice settlement fields                                                                                                                                                                                 |
| `SeasonQualifyReminder`      | one last-week reminder per `(cycleId, userId)` (unique), `bagsToQualify`, `outcome`                                                                                                                                                                                                                       |
| `VotingAuditLog`             | admin and cron transitions per cycle; TTL 2 years on `createdAt`                                                                                                                                                                                                                                          |
| `voting_season_dates_lock`   | no schema: one lock document (`owner`, `lockedUntil`) held while a create or a date edit checks and writes                                                                                                                                                                                                |
| `Counter` (id `votingCycle`) | source of `cycleNumber`                                                                                                                                                                                                                                                                                   |

Grand prize claims are `PrizeClaim` documents (`source: VOTING`), owned by the
prize-claim schema outside this module; a partial unique index there is what
stops a double claim.

## Jobs and events

| Job                                    | Schedule constant            | Lock (`CronLockName`)        | Does                                                                                            |
| -------------------------------------- | ---------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `VotingCron.checkCommunityGoal`        | `VOTING_COMMUNITY_GOAL`      | `VOTING_CYCLE_TRANSITION`    | goal met: open voting; end date passed: expire; then auto mode (`SeasonRolloverService`)        |
| `VotingCron.checkBallotClose`          | `VOTING_BALLOT_CLOSE`        | `VOTING_TALLY`               | close and tally voting past `ballotClosesAt` (the season end); finish a tally stuck over 10 min |
| `VotingCron.retryFailedSnapshots`      | `VOTING_SNAPSHOT_RETRY`      | `VOTING_CLEANUP`             | writes the eligibility list again: not ready, or older than `ELIGIBILITY_REFRESH_MS` (1 h)      |
| `SeasonWinnerNoticeSweepTask`          | `SEASON_WINNER_NOTICE_SWEEP` | `SEASON_WINNER_NOTICE_SWEEP` | queues again the winner pushes whose job was lost                                               |
| `SeasonLiveWinnersTask.refreshWinners` | `SEASON_LIVE_WINNERS`        | `SEASON_LIVE_WINNERS`        | stores who would win the live season's grand prize now in Redis (`season:live-winners:<id>`)    |
| `SeasonLiveWinnersTask.sendReminders`  | `SEASON_QUALIFY_REMINDER`    | `SEASON_QUALIFY_REMINDER`    | last week of a season: one push to each prize-rank player short of `minimumBags`                |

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
- **Vote** (`VotingService.castVote`): open from the bag goal to the season end
  (`ballotClosesAt` is `cycleEndDate`). Who may vote is decided at the vote: the
  player's bags in the season up to now reach `minimumBags`, so a player who
  qualifies while voting is open votes once. One person, one vote:
  `totalWeightedVotes` equals `voterCount`. Refusals in order: `NO_ACTIVE_CYCLE`
  (404), `BALLOT_NOT_OPEN` / `BALLOT_CLOSED` (400), `INVALID_PRIZE` (400),
  `NOT_ELIGIBLE` (403, bags short), `ALREADY_VOTED` (409, also on E11000 from
  the unique index).
- **Tally** (`VotingService.runTally`): most votes wins; a tie goes to the prize
  listed first; a season nobody voted in elects its first prize. A season with
  no prize listed elects none.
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
- **Season dates** (`VotingService.assertSeasonDates`, calendar in
  `packages/shared` `utils/season-calendar.ts`): a season runs from
  `cycleStartDate` up to, not including, `cycleEndDate`, one half-year at Tunis
  midnight. Checked only when a date changes, in order: an end on or before the
  start is `VOTING_SEASON_ENDS_BEFORE_START`, anything but one half-year
  `VOTING_SEASON_NOT_HALF_YEAR`, a changed start before the current half-year
  `VOTING_SEASON_STARTS_IN_PAST` (the current one is accepted), and a range that
  starts before another season ends (its end date, or its early close
  `standingsFrozenAt`) and ends after it starts `VOTING_SEASON_OVERLAPS` (all
  400, on create and on a date edit). Seasons stored before 2026-11-22 keep
  their dates (owner). Creates, date edits, activations and the roll-over take
  one lock (`voting_season_dates_lock`), so two at once cannot both pass the
  overlap check. Activating a draft over a season that is not a draft is
  `VOTING_SEASON_OVERLAPS`, a draft whose end has passed
  `VOTING_SEASON_STARTS_IN_PAST`. The auto mode switch is written under the same
  lock, so the roll-over sees a switch turned off or runs before it.
- **Starting progress** (`utils/season-seed.util.ts`): a season that starts in
  the past (an activation, a late roll-over) is made live with the bags already
  saved in it, in the same write, so no seed is ever owed. An order processed in
  the milliseconds around that write may be counted twice or not at all (points
  rows carry the processing time, the live count the completion time): a
  recorded trade-off on a figure that only says when the target is met.
- **Auto mode** (`services/season-rollover.service.ts`, owner 2026-11-18 and
  2026-11-22): when the latest season that is not a draft has closed with
  `autoNextSeason` on and none is live, the community-goal cron starts the next
  half-year once it has begun, as a copy of it (name, prizes, discount,
  recipient count, minimum bags, target), at the latest the current half-year,
  never one already over. Drafts are passed over and stay drafts. The lock and
  the unique `isLive` index let one writer through; audit `AUTO_START`. Only
  that latest season's switch decides; the switch on an older season starts
  nothing.
- **Votes opened before 2026-11-22**: migration
  `20261122-03-open-votes-close-at-season-end` moves their `ballotClosesAt` to
  `cycleEndDate`; the tally counts their votes one each.
- **Claims from an account no longer active**: a claim of a frozen season (grand
  prize or discount) answers 403 `ACCOUNT_INACTIVE` unless the user is `ACTIVE`
  and the loyalty account is on; a restored account can claim.
- **Who wins**: the vote elects the prize, the frozen leaderboard decides who
  gets it (`voting-prize.service.ts`, `season-standings.service.ts`). Owner,
  2026-10-26: a player whose bags in the season (order rows of `pointsHistory`
  from `cycleStartDate` to the season end, or the close if earlier,
  `bagsCountedUntil`, `bagCount` defaulting to 1) are short of `minimumBags`
  keeps their rank and discount and is passed over; the prize goes to the next
  qualified rank, and fewer qualified players than slots means fewer winners.
  `SeasonStandingsService.winners` is the one computation: the close stores its
  result (`grandPrizeWinnerIds`, not selected by default) and marks those rows
  owed the push; the claim, the claim status, `my-prize` and the admin winners
  list read it. A season created without `minimumBags` stores 18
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
- Constants: `voting.constants.ts` (`ELIGIBILITY_REFRESH_MS` 1 h,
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
  `season-half-year.integration.spec.ts` (calendar, live votes, auto mode),
  `season-winner-notice.integration.spec.ts`,
  `season-progress.integration.spec.ts`
