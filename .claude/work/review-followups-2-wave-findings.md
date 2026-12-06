---
status: done
---

# Fix-wave review: four lenses on origin/master...da02fbc8 (2026-10-26)

Raw output of the four lenses (`.claude/rules/adversarial-review.md`), one agent
each, run on the branch after every wave was committed and the full gate passed.
Grouped into fix tasks in `review-followups-2-2026-10.md` (wave 2).

---

# Lens 1 - Edge case hunter: fix/review-followups-2 (origin/master...HEAD)

Unhandled reachable paths only. No severity, no ranking.

## Season close (apps/food-waste-backend/src/voting/services/season-standings.service.ts)

L1. season-standings.service.ts:242-265 + 278-292 + 384-391 - takeover after a
run that already finished `rank()`. Trigger: run A completes `rank()`
(SeasonStanding rows written), then its close write at :179 throws (network) or
the process dies before it. Run B takes over (immediately after `releaseFreeze`,
or after FREEZE_LEASE_MS) and `stage()` resumes from `lastAccountId`, drafting
any account with `_id > lastAccountId` that gained points since (a new user's
first order). What happens: B's `rank()` recomputes ranks over the larger draft
set; `$merge whenMatched: keepExisting` keeps A's rows, and the new user's row
is inserted with a rank an existing row already holds -> E11000 on the unique
`{cycleId, rank}` index. The catch releases the freeze, every later run resumes
the same drafts and fails the same way. Nothing clears the standings on the
takeover path (only the `fresh` path at :235 does), so the season never closes.
Expiry retries every 5 min forever; a tally stops after MAX_TALLY_ATTEMPTS.

L2. season-standings.service.ts:242-258 + 348-394 - takeover while the holder is
still alive in `rank()`. Trigger: `rank()` (no heartbeat inside it) runs past
FREEZE_LEASE_MS on a large leaderboard; another run takes over. What happens:
two `$merge` into the same standings concurrently, over different draft sets (B
re-reads accounts after `lastAccountId`) -> duplicate-key failure on
`{cycleId, rank}` or `{cycleId, userId}`, then L1's permanent state.

L3. season-standings.service.ts:376-379 +
season-winner-notifier.service.ts:183-188, 322-331 - winner push for a season
that is not closed. Trigger: a tally's `rank()` marks
`winnerNoticePending: true` on the top ranks, then the close write at :179 fails
or returns null (crash, takeover, error). What happens: the rows stay pending
with a fresh `createdAt`; `sendOwed` (every 5 min, 5 min grace) and `deliver`
never check that the season is closed (`standingsFrozenAt` / status), so "you
won" pushes go out for a season still TALLYING, whose ranks may then be
recomputed (fresh path deletes them) or never become final (L1).

L4. season-standings.service.ts:381 (`createdAt: '$$NOW'`) +
season-winner-notifier.service.ts:187, 310 - notice window counted from the
ranking, not the close. Trigger: rows written by an earlier run's `rank()` are
kept by `keepExisting`; the season closes much later (tally stuck past
MAX_TALLY_ATTEMPTS, admin's manual tally days later). What happens: when the
close lands more than SEASON_WINNER_NOTICE_WINDOW_MS (7 days) after the rows
were ranked, the next sweep marks every owed push EXPIRED and no winner is told.

L5. season-standing-draft.schema.ts:5, 52-55 + season-standings.service.ts:259 -
resume after the draft TTL. Trigger: a freeze stalls with `lastAccountId` set
(tally after 5 failed attempts) and is resumed more than 30 days later (admin
manual tally). What happens: the TTL has deleted the drafts already read, the
takeover resumes after `lastAccountId`, and the season is ranked on only the
accounts after it.

L6. season-standings.service.ts:168-172 + 235-238 - failure in the fresh path's
cleanup. Trigger: either `deleteMany` in `takeFreeze` throws after the freeze
was written. What happens: `takeFreeze` runs before the `try`, so
`releaseFreeze` never runs; the season waits the full lease. The next run takes
over (same `from`), which never clears standings, so rows left by an abandoned
freeze of another close stay and feed L1.

L7. season-standings.service.ts:189-191 - close write matches nothing. Trigger:
status or `still` changed during the freeze (goal met during an expiry freeze),
or the freeze was taken over. What happens: returns null without releasing the
freeze or dropping drafts; standings written by `rank()` stay on a season that
is not closed (for an expiry overtaken by `openBallot`, until the later tally's
fresh path).

L8. voting.service.ts:426-441 (`expireCycle` `still`) - end date moved during an
expiry freeze. Trigger: an admin extends `cycleEndDate` (editable while ACTIVE)
while the multi-minute expiry freeze is running. What happens: `still` re-checks
only bag progress, not `cycleEndDate <= now`, so the season is expired although
its end date is now in the future.

## Voting dates and tally cron

L9. voting.service.ts:235-266 - end before start. Trigger: `createCycle` /
`updateCycle` with `cycleEndDate <= cycleStartDate` (or an ACTIVE season's end
moved before its start). What happens: nothing refuses it; the overlap query
treats the inverted range as overlapping nothing.

L10. voting.service.ts:120-123, 162-168 vs 205-209 / 136 - overlap check is
read-then-write. Trigger: two concurrent `createCycle` (double submit, two
admins) or a create racing an update of dates. What happens: both pass
`assertSeasonDates` and both write: overlapping seasons are stored.

L11. voting.service.ts:162-167 - `startChanged` means "sent", not "changed".
Trigger: an API client resends a DRAFT season's unchanged start date after that
day has passed. What happens: VOTING_SEASON_STARTS_IN_PAST although the start
did not change (the web form only sends a changed start).

L12. voting.cron.ts:171-187 - an attempt that ends without a throw. Trigger:
`resumeTally` returns null (runTally's ConflictException: `closeSeason` returned
null because the lease was held, the stage lost its lease, or the close write
matched nothing). What happens: the attempt is consumed (`tallyAttempts`
incremented) but `tallyLastError` is not written and the "cron stops retrying"
log never fires on the last one; the season can sit in TALLYING with attempts
exhausted and no recorded reason.

## Loyalty

L13. gamification.service.ts:1005, 1036-1047 - purchase streak on a retried
order across a season start. Trigger: an order completes in season A; its
purchase-streak step fails and `retryDueOrderCompletions` reruns it (up to
~10h20m later) after season B started. What happens: `seasonStart` is taken from
`now`, `pickedUpAt < seasonStart`, the step returns notCompleted without
throwing, the order's work is marked finished, and its bags are never counted in
season A.

L14. owed-order-points.service.ts:117-155 - each run restarts at the window
start. Trigger: more than MAX_PAGES x PAGE_SIZE (1,000) completed orders of one
kind between `now - 48h` and an owed order. What happens: every hourly run
re-reads the same oldest 1,000 (mostly already paid) and stops; an owed order
beyond them is reached only if, within some hour, fewer than 1,000 orders
precede it in the window; at a high enough rate it leaves the window unpaid.
Orders sharing the page-boundary millisecond are also skipped within a run
(acknowledged in the comment).

L15. owed-order-points.service.ts:137 + order-events.listener.ts:131-139 - owed
order of a closed account. Trigger: an order whose event failed to pay, customer
has no loyalty account, account closed/anonymised within the 48h window. What
happens: the sweep's `completeOrder` hits LOYALTY_ACCOUNT_NOT_FOUND and creates
a loyalty account for the closed/anonymised user, then pays it.

## Offers

L16. offers.service.ts:2319-2343 - `cancelReservation` is not tied to the
admin's own reservation. Trigger: an admin cancels N bags on an offer whose
`reservedQuantity` is held by customers' orders (not by an admin reservation).
What happens: the guard `reservedQuantity >= quantity` passes, customers'
reserved bags are returned to stock (and the stock sync can move SOLD_OUT ->
ACTIVE), so the offer can be sold beyond what is physically held.

## Web

L17. apps/web/src/lib/action-error-toast.ts:29-39 - user-dismissed toast.
Trigger: the user closes the error toast, then the action fails again within
sonner's exit animation. What happens: `shown` is still true and `generation`
was not bumped, so the new error reuses the dismissed id - the exact
merge-into-dismissed-toast case the generation counter exists for - and is taken
down with it.

## Mobile leaderboard

L18. LeaderboardScreen.tsx:85-86, 159-176, 214-217 - closed season whose claim
status is not fetched. Trigger: no season running (`activeCycle === null`) while
`challengeEnded` is false (it comes from the monthly bag goal's `endDate`, not
the voting season), or the claim-status query is loading/failed. What happens:
`claimStatus` is undefined, so the tier is projected from the live rank against
DEFAULT_PRIZE_RANKS (3) and the default 10 %, instead of the closed season's
`eligiblePrizeType`, `recipientCount` and percent.

## Scripts

L19. scripts/mask-stream.mjs:33-36 + mutate-changed.sh / test-db-local.sh
`MASKS` - username masked only in encoded form followed by `:`. Trigger: a
username with characters `encodeURIComponent` changes, printed raw (driver
error, URI echo). What happens: the raw username is not in MASK_SECRETS and
passes through (only `${UE}:` is masked).

---

# Lens 2 - Deletion check: origin/master...HEAD (fix/review-followups-2)

Read-only pass over every file with removed or replaced lines. Each finding is
an inference from reading the code, not a reproduced failure. Line numbers are
at HEAD unless marked "master".

## Findings

### D-1 Season close: removed transaction made the winner push owed only once the season was closed; the notifier does not re-establish that

- Old (master `season-standings.service.ts` closeSeason): standings rows with
  `winnerNoticePending: true` existed only after the commit that also set
  COMPLETED. Removed test `season-winner-notice.integration.spec.ts` "a close
  that rolls back owes nothing" pinned it.
- New: `rank()` writes the rows with
  `winnerNoticePending: { $lte: rank, noticeRanks }`
  (`season-standings.service.ts:348-395`, `$merge` at :385) **before** the close
  write (:179-188). If the process dies or the close write throws (catch
  :194-197 only releases the freeze), the rows stay, owed.
- Readers do not check the season is closed: `SeasonWinnerNotifier.sendOwed`
  (`season-winner-notifier.service.ts:322-333`) filters only on
  `winnerNoticePending`/`createdAt`/`winnerNoticeNextSweepAt`, and `deliver`
  (:183-191) reads the cycle only for the prize name.
- Timing: the sweep picks rows up after `SEASON_WINNER_NOTICE_GRACE_MS` = 5 min
  (`voting.constants.ts:63`); the stuck-tally retry waits `STUCK_TALLY_AFTER_MS`
  = 10 min (:37) and gives up after 5 attempts (:45). So "you won" can be pushed
  for a season still TALLYING, with no prize name (`cycle.winnerPrizeId` still
  null), and even for one that never closes.
- The replacement test ("a close whose freeze fails part way owes nothing until
  it closes") fails at the accounts read, i.e. before `rank()`, so it does not
  exercise this window.

### D-2 `SeasonStanding.createdAt` no longer means "the close"

- `rank()` sets `createdAt: '$$NOW'` (:381) and
  `$merge whenMatched: 'keepExisting'` (:388) keeps rows from an earlier failed
  run. The schema comment still says "The close, written by `timestamps`; the
  winner push window counts from it" (`season-standing.schema.ts`, createdAt
  doc). The 7-day notice window and the 5-min grace therefore run from the first
  rank attempt; `sendOwed`'s drop step (`createdAt < windowStart`, :309-313)
  applies to rows of a non-closed cycle too.

### D-3 Rollback on failure not re-established for standings kept across a takeover

- Old: an aborted transaction left no standings; a retry ranked from scratch.
- New: a takeover with the same `from` (`takeFreeze` :242-265) keeps existing
  standings (only the fresh path deletes them, :235-238). `stage()` resumes
  after `lastAccountId` (:286) and drafts any account created since (larger
  `_id`), so the draft set can grow after a run that already ranked (failure
  during or after `rank()`, before the close write).
- `rank()` then recomputes ranks over the larger set; existing rows keep their
  old rank (`keepExisting`), new rows get ranks computed on the new set. With
  the unique `{cycleId, rank}` index (`season-standing.schema.ts:113`) the
  `$merge` can hit E11000 on every retry (the close never completes: cron
  attempts and manual tally hit the same rows), or, without a collision, frozen
  ranks mix two rankings.
- None of the closeSeason tests I read (`season-standings.integration.spec.ts`
  :1573-1750, :1008-1062) add an account between a run that reached `rank()` and
  its takeover. The spec's open question covers only the cross-`from` case.

### D-4 Point-in-time consistency of the ranking across accounts is not re-established

- Old: master `freeze()` read every account through one cursor inside the
  close's transaction (`.session(session)`), so all points (and the filter) came
  from one snapshot, the same one the guarded close used.
- New: `stage()` reads 1000 accounts per batch and their users' status per batch
  (:285-300) at different moments; measured 185 s for 500k accounts, longer
  across a takeover (lease 10 min). Points earned during the freeze count for
  accounts with a later `_id` and not for earlier ones; an account that crosses
  0 -> >0 points or becomes ACTIVE after its batch is left out. The test at
  `season-standings.integration.spec.ts:1048-1056` asserts this per-account
  freeze as intended; the spec Decision (W-C, 2026-10-26) records the batching
  but not the loss of a single-instant ranking.

### D-5 A close write that loses its guard leaves its artefacts

- Old: a close callback returning null wrote nothing (inside the transaction).
- New: `closed === null` (:189-191) returns without releasing the freeze or
  dropping drafts/standings, e.g. an expiry whose `still` (goal not met) fails
  because the goal was met during the freeze. Rows and `standingsFreeze` (from
  ACTIVE) stay on a cycle that goes on to BALLOT_OPEN; cleared only by a later
  fresh freeze for TALLYING. No reader found that sees them (claims and winners
  are gated on `standingsFrozenAt`; expiry rows owe no push).

### D-6 Security docs still point at removed compose / env lines

- `docs/security/post-closure-todo.md:75-106` (P1) lists RabbitMQ literals at
  `docker-compose.yml` 201-202 and 310 and `.env.example:164`, all removed; its
  Redis row says line 306, which is 280 at HEAD (308 on master).
- `docs/security/closure-2026-09-10-remediation.md:55-56, 159, 282` say
  `RABBITMQ_URL` remains a literal in `docker-compose.yml`.

### D-7 Docs referencing deleted files or a removed direct dependency

- `md-file/MVP-PRODUCTION-READINESS.md:380` links the deleted
  `RABBITMQ_MIGRATION_SUMMARY.md`; `md-file/EVENT-PUBLISHERS-STATUS.md:82` says
  `src/users/events/user.events.ts` is "Created". Both files carry the "Removed
  2026-10-26" banner.
- `docs/decisions/dependency-history.md:55` says the `minimatch@^10` override
  "patches the backend's direct `minimatch 10` production path"; the backend's
  direct `minimatch` dependency was removed
  (`apps/food-waste-backend/package.json`). The override in root
  `package.json:172` still applies to other paths (`minimatch@10.2.6` remains in
  the lockfile), so only the doc is stale.

### D-8 Newly dead references to the removed transport

- `common/constants/sensitive-env-keys.ts:17` (`RABBITMQ_URL|AMQP_URL`) and its
  spec :31; `config/weak-secrets.ts:22` (`'rabbitmq_dev_password'`);
  `test/boot/app-module-wiring.integration.spec.ts:60-61` (deletes
  `RABBITMQ_ENABLED`/`RABBITMQ_URL` from env); `.gitleaks.toml` amqp entries;
  `cspell.json` AMQP words. None is read by code that still exists.
- `leaderboard/leaderboard-cache.service.ts:19`: TTL justified by "the order
  queue's messages live 24 hours" (the RabbitMQ TTL). The 7-day TTL still covers
  the new retries (last at ~10h20m, owed sweep looks back 48 h), so only the
  justification is gone.

### D-9 Open owner call superseded by a migration that deletes the data

- `.claude/work/review-followups-2-2026-10.md:325` still lists "Stored shop
  reviews written without an order: keep, hide, or migrate?" as an open owner
  call, while decision 2 (:231, :243) and migration
  `20261026-01-reviews-belong-to-an-order.ts` hard-delete them.

## Checked and found re-established (or intentionally retired)

- Every RabbitMQ routing key with a domain handler on master has an `@OnEvent`
  handler for the same event name in a class registered in its module (auth,
  donations x2, establishments, favorites, ReviewEventListener, loyalty x3,
  notifications x2, offers, order-issues, orders, reviews), pinned by
  `test/events/event-bus-listener-parity.spec.ts`.
  `review.updated/deleted/analyzed` were drain-only (retired). The three
  `users/listeners/*` were registered in no module and only logged;
  `users/events/user.events.ts` has no importer left.
- `EventEmitter2Adapter.emit` body moved verbatim into `EventBusService.emit`;
  `CommonModule` and `AppModule` drop `RabbitMQModule` cleanly; no code reads
  `RABBITMQ_*`; no `@golevelup`, `RabbitSubscribe`, `Nack`, `AmqpConnection`
  left in code, CI, scripts or configs; `minimatch` had no other backend
  importer.
- Nack(true) redelivery retired by owner decision (2026-10-26, production never
  set `RABBITMQ_ENABLED`); loyalty `order.completed` now has MongoDB retries.
- Season close: concurrency guard (lease + runId on the close write), "never
  closed without its standings" (`standingsFrozenAt` set only by the final
  guarded write), `prizeElected` = `results.length > 0` equals master's
  `winnerPrizeId` test, `recipientCount` locked outside DRAFT/ACTIVE.
- `REVIEWS_LOAD_FAILED`: the create route can no longer answer it
  (`readCreatedReview` never throws; outer catch maps to REVIEW_FAILED); the
  code stays in the catalog for the read routes; no web/mobile consumer left.
- Web voting payloads: `ApiSchemas` CreateCycleDto/UpdateCycleDto/
  UpdatePrizeClaimDto/CreatePrizeOptionDto match the removed hand-written fields
  (discountPercent made optional again); `BulkOfferRefusalCode` was
  module-private.
- Script masks: `mask-stream.mjs` masks the same three values (raw password,
  encoded password, `encodedUser:`) as fixed strings; only cosmetic change is
  `***` instead of `***:` for the user. Pipeline exit status unchanged.
- `existsSync` README lookup: not in this branch's diff (changed on master by PR
  #159); this branch only adds the case-sensitivity test.
- Removed tests: each RabbitMQ-only case retired with the transport; referral,
  streak "undo", cascade-restore and bulk-action cases replaced by tests of the
  new transactional / integration behaviour.

---

# Lens 3 - Claims check, fix/review-followups-2 (origin/master...HEAD)

Read-only. Code traced first, then the claims read: commit messages, the spec
(Tasks, Decisions 2026-10-25/26), comments the diff adds, voting/README.md,
loyalty.md. The 500k timing numbers were skipped. Verified claims are not
listed.

## Falsified

F-1. Claim (spec W-B acceptance): "every event that had a RabbitMQ handler still
has an `@OnEvent` handler (checked by a test, not by reading)". The parity spec
header says the same: "The table below is every (listener, event) pair that had
a RabbitMQ twin" (test/events/event-bus-listener-parity.spec.ts:6). Contradicted
by: commit 4e6e7ca2 removed `@RabbitSubscribe` handlers for `review.updated`,
`review.deleted` and `review.analyzed` (no-op drains). None of them has an
`@OnEvent` at HEAD (src/listeners/review-event.listener.ts:58-61 says so, and
master had none either). The parity table leaves them out on purpose (spec ~line
97). The 14 `user.*` events of the three `users/listeners/*` files (8 + 1 + 5,
e.g. `user.email.verified`, `user.password.changed`, `user.mfa.disabled`) also
had RabbitMQ handlers. Their files were deleted in 286c604f, so none has a
handler now. The table has 30 pairs, not the 47 removed (or the 44 the commit
message counts). `module: ... null when no module does (see below)` (line 55)
has no remaining null case. Why: the claim says "every". 17 of the 33 distinct
events with a removed RabbitMQ handler have no `@OnEvent` handler at HEAD. The
deletions are documented, but the claim and the test header still say "every".

F-2. Claim (spec W-B acceptance): "no `RabbitSubscribe` / `golevelup` /
`RABBITMQ_` left outside history docs". Contradicted by:
src/common/constants/sensitive-env-keys.ts:17 (`RABBITMQ_URL`, kept on purpose
per commit 4e6e7ca2) and test/boot/app-module-wiring.integration.spec.ts:60-61
(`RABBITMQ_ENABLED`, `RABBITMQ_URL` in EXTERNAL_SWITCHES). No commit or spec
line gives a reason for the second one.

F-3. Claim (packages/shared/src/utils/season-discount.ts:13-16,
`MIN_BAGS_FOR_DISCOUNT`): "Below it the server answers NOT_LISTED and refuses
both claims (`LEADERBOARD_NOT_LISTED`)". Contradicted by:
`VotingPrizeService.claimPrize`
(voting/services/voting-prize.service.ts:157-185) and `getMyPrize` rank through
`SeasonStandingsService.winners` -> `frozenWinners`. That reads rank only, never
`totalBagsSaved`. The freeze drafts every `PRIZE_RANKING_FILTER` account
(isActive and points > 0) whatever its bags (season-standings.service.ts:286).
Only the discount path checks bags (prize-claim.service.ts:275, 311). Why: an
account with points and 0 bags inside the top `recipientCount` is refused the
discount, but its grand-prize claim succeeds. getMyPrize reports
`isWinner: true`, and its standing row is marked `winnerNoticePending`.
Meanwhile the claim status sends `eligiblePrizeType: null` for that account.
Only the discount claim is refused, not both.

F-4. Claim (season-standings.service.ts:157-159): "Every step is idempotent ...
so a step repeated by a takeover changes nothing". Also rank() at :345-346:
"Rows already written by an earlier run are kept: the drafts do not change once
read, so their ranks are the same." Contradicted by: a takeover resumes
`stage()` from `lastAccountId` (:286, `_id: { $gt: last }`). After the earlier
run read the last batch, that query still finds accounts created since then, or
newer accounts that just got their first points, and drafts them. If the earlier
run's `$merge` had written part of `seasonstandings` and then failed (the catch
at :193 calls releaseFreeze, so the takeover can start at once) or died,
`whenMatched: 'keepExisting'` (:388) keeps those rows. The new ranking counts
drafts the old one did not have. Why: existing drafts do not change, but the set
of drafts grows. Kept rows keep ranks that the new run computes differently:
duplicate or skipped ranks, and `winnerNoticePending` set on the wrong rows.

F-5. Claim (stage() doc, season-standings.service.ts ~270-276): "A user closed,
suspended, blocked, anonymised or never verified at the close takes no rank".
voting/README.md says "Only accounts whose user is `ACTIVE` are ranked."
Contradicted by: user status is read once per batch, while that batch is staged
(:298). Drafts are `$setOnInsert` and kept across a takeover. The close write at
:180-188 does not check status again. Why: status is judged when the account's
batch was read. That can be minutes before the close at 500k accounts, or longer
when a run died and the next run resumed after the lease. It is not judged at
the close. An account suspended in between keeps its rank and pushes the
accounts below it down. `mayClaim` refuses its claim, but it still holds the
slot and gets the winner push.

F-6. Claim (voting-cycle.schema.ts:96-100, `StandingsFreeze`): "removed by the
write that closes the season, so a season carries one only while it is still in
play (ACTIVE or TALLYING): readers never see a season closed on a half-written
ranking." Contradicted by: closeSeason returns null when the guarded close no
longer matches (season-standings.service.ts:189-191), and it does not release or
unset the freeze or drop the drafts. Example: an expiry freeze (`from: ACTIVE`,
`still: progress < target`) is held while the goal is met, ACTIVE ->
BALLOT_OPEN. The close then finds nothing, and the `{from: ACTIVE}` freeze, its
drafts and its standings rows stay on the season through BALLOT_OPEN. A tally's
fresh takeFreeze later clears them. Why: a season can carry a stale freeze in
BALLOT_OPEN. This also answers the spec's open question ("check whether the two
closes can overlap at all"): they can.

F-7. Claim (owed-order-points.service.ts:21-23): an hourly sweep "still sees
every order dozens of times before it leaves the window".
owed-order-points-sweep.task.ts:12: "an order is checked about 48 times before
it leaves it". Contradicted by: each run starts at `now - 48h`, oldest first,
and reads at most MAX_PAGES x PAGE_SIZE = 1000 orders per kind, already-paid
orders included (payKind, :113-150). Why (arithmetic): "about 48 times" holds
only while a kind has 1000 or fewer completed orders in 48 h (about 21 an hour).
Above that, each run reads only the oldest 1000. A newer order is reached only
as it ages toward the end of the window. Above about 1000 an hour, some orders
are never read.

F-8. Claim
(apps/mobile/src/features/leaderboard/screens/LeaderboardScreen.tsx:151-153):
"The claim status ... sends the default 10 (and 0 winners) when no season has
closed yet". Contradicted by: prize-claim.service.ts:109 now sends
`recipientCount: null` (b8bfe09b). The same branch's commit made the comment
stale.

F-9. Claim (voting/README.md:103-105): "dates sharing a day with another season
... `VOTING_SEASON_OVERLAPS`". Contradicted by: `assertSeasonDates`
(voting.service.ts:219-265) compares instants (`endsAt > start`; "one may start
the moment the other ends"). The admin form sends a picked day as midnight UTC
(CycleFormDialog.tsx:147 `toIso`). Why: a season whose end date is day D and a
new one whose start date is D (the admin picked D for both) are accepted. The
README describes a day-based rule; the code applies an instant-based one.

F-10. Claim (scripts/mask-stream.mjs:6-7): "The secrets come from MASK_SECRETS
(one per line), not from argv, so they never appear in a process list". Commit
b521f588 says secrets are "passed by env rather than argv". Contradicted by:
both callers compute the encoded password with
`encode() { node -e '...' "$1"; }` (scripts/test-db-local.sh:16,
scripts/mutate-changed.sh:37). That passes the raw password as an argv entry of
a node process. The line predates the branch. Why: the scripts as a whole still
put the password in a process list. The stated outcome of the change does not
hold.

F-11 (inference). Claim (commit b521f588): both scripts now mask "raw and
encoded secrets". Contradicted by: scripts/test-db-local.sh reads the raw
username `U` (:18) but masks only `${UE}:` (:23). mutate-changed.sh does the
same (:41). The replacement also drops the colon the old sed kept (`***:` became
`***`). Why: only the password is masked raw and encoded. The username, which is
part of the credential pair, is masked only in its encoded form followed by a
colon.

---

# Lens 4 - Verification gap, branch fix/review-followups-2 (`git diff origin/master...HEAD`)

Read-only pass. No suite was run. "Runs" means: backend unit (`jest.config.js`,
ignores `*.integration.spec.ts`), backend `test:db`
(`jest-integration.config.js`, roots `src/` + `test/`, run in CI by
`scripts/ci/test-integration.sh`), web / mobile Jest, root `pnpm test:scripts`
(run in CI by `scripts/ci/verify.sh`). Gaps only; behaviours whose tests I read
and found sufficient are listed at the end, without detail.

## Regression gaps

### RG-1 - Season-standing drafts TTL index

- Code: `voting/schemas/season-standing-draft.schema.ts:58-61`
  (`{ createdAt: 1 }`, `expireAfterSeconds: SEASON_STANDING_DRAFT_TTL_SECONDS`).
- Smallest regression: the TTL index is dropped, or `expireAfterSeconds` is
  changed. A freeze that is abandoned (a crash with no resume, or a close taken
  over by another close) then leaves its drafts behind for good.
- Tests read: `database/__tests__/index-plan.spec.ts` (tests `planIndexes` on
  made-up input only); `season-standings.integration.spec.ts:1567` (checks that
  a _closed_ season's drafts are deleted by `dropDrafts`, not by the TTL). CI's
  `verify:indexes:strict` compares the schema with the DB built from that same
  schema, so a change to the schema is not drift.
- Searched: `SEASON_STANDING_DRAFT_TTL`, `seasonstandingdrafts`,
  `SeasonStandingDraft` and `expireAfterSeconds` in every backend `*.spec.ts`.
  No test reads the index.

### RG-2 - The stuck-tally cron leaves a live freeze alone (heartbeat clause)

- Code: `voting/voting.cron.ts:150-162`, the third `$and` entry:
  `standingsFreeze.heartbeatAt` must be null or `<= cutoff`.
- Smallest regression: drop that entry. With an old `tallyStartedAt` and a
  freeze still writing, the cron then claims an attempt (`$inc tallyAttempts`,
  which also resets `tallyStartedAt`). `resumeTally` gets null back from the
  lease and returns null. Each tick during a long close spends one of the
  `MAX_TALLY_ATTEMPTS`, and the cron can stop for good on a season that is still
  closing.
- Tests read: `voting/__tests__/voting.cron.spec.ts` (mocked `findOneAndUpdate`;
  reads only `filter.$and[0].$or[0].tallyStartedAt`);
  `season-standings.integration.spec.ts:688-813` (none of these seeds
  `standingsFreeze`); `:1609` "leaves a freeze another run is still writing to
  it" (calls `closeSeason` directly, not through the cron).
- Searched: `heartbeatAt`, `standingsFreeze` and `tallyAttempts` across backend
  specs. The only hits are in season-standings `closeSeason` cases and the
  attempt-cap case.

### RG-3 - `tallyLastError` is cut to 500 characters

- Code: `voting.cron.ts:196` (`message.slice(0, MAX_TALLY_ERROR_LENGTH)`).
- Smallest regression: drop the slice. A driver error with its full detail is
  then stored on the cycle document.
- Tests read: `voting.cron.spec.ts` ('Transaction aborted', 19 chars);
  `season-standings.integration.spec.ts:778` ('tally broke'). Neither sends a
  message longer than 500.

### RG-4 - `ACCOUNT_INACTIVE` is only exercised on a COMPLETED season with an elected prize

- Code: `prize-claim.service.ts:233-237` (`requireActiveClaimant`, discount) and
  `voting-prize.service.ts:168` (grand prize). Both are gated only on
  `hasFrozenStandings`.
- Smallest regression: the discount guard is moved under the grand-prize path,
  or gated on `hasGrandPrize` or on `status === COMPLETED`. Then an inactive
  account can still claim the discount of an EXPIRED season (bag goal not met)
  or of a COMPLETED season nobody voted in.
- Tests read: `season-standings.integration.spec.ts:857-946`. `closedSeason()`
  always does `voteFor` + `closeBallot`, so the season is COMPLETED with
  `winnerPrizeId` set.
- Searched: `ACCOUNT_INACTIVE` in every backend spec. The only other hits are
  auth suites.

### RG-5 - Mobile with `recipientCount: null` and no season running

- Code:
  `apps/mobile/src/features/leaderboard/screens/LeaderboardScreen.tsx:160-162`
  (`claimStatus?.recipientCount ?? DEFAULT_PRIZE_RANKS`).
- Smallest regression: the fallback becomes `?? 0`, or the `??` goes away. With
  no running season and the null the server now sends
  (`prize-claim.service.ts:109`), the cards then read "Top 0" again.
- Tests read: `LeaderboardScreen.test.tsx`. Every `NO_CLOSED_SEASON` use (lines
  302, 326, 384, 559) also sets a running season, and the one no-running-season
  cutoff case (line 580) sends `recipientCount: 5`. `prizeTiers.test.ts` does
  not reach the screen expression.
- Searched: `recipientCount: null` across web, mobile and backend tests. The
  only hits are backend (`prize-claim.service.spec.ts:256`,
  `season-standings.integration.spec.ts:1154`).

### RG-6 - `mutate-changed.sh`: merge-base exit and the rename filter

- Code: `scripts/mutate-changed.sh:17-24` (`exit 2` when there is no merge base;
  `--diff-filter=AMR`).
- Smallest regression: go back to the inline `$(git merge-base ...)` with no
  exit (with no base, only the working tree is mutated), or drop `R` from the
  filter (a file renamed and edited on the branch is skipped).
- Tests read: `scripts/__tests__/mask-stream.test.mjs:73-85`, which only reads
  the script's text for the mask pipe. The `test:scripts` list in `package.json`
  has no test that runs `mutate-changed.sh`.
- Searched: `mutate-changed` in `scripts/__tests__` and in app scripts.

## Missing-adoption gaps

### MA-1 - `tallyAttempts` / `tallyLastError` are "for the admin", but nothing reads them

- Only the schema and `voting.cron.ts` refer to them. There is no field in
  `apps/web/src/types/voting.ts`, no UI, and no DTO. When the cron stops after 5
  attempts the admin has no on-screen signal, and no test could notice. Already
  listed in the spec's Open questions ("web and mobile do not show ...");
  repeated here because it is a missing-adoption shape.

### MA-2 - `completionPending.parkedAt` is "for a person to look at", but nothing reads it

- `loyalty-account.schema.ts:72,94`; written at `loyalty.service.ts:561`. No
  reader in `src/` or `apps/web`: there is no admin list, count or alert, only
  one `logger.error` line. A parked order's friend, business, community-goal and
  season-bag steps are never done unless someone searches the logs.

## Broken-verification gaps

### BV-1 - Stale mobile fixture: `NO_CLOSED_SEASON` still sends `recipientCount: 0`

- `LeaderboardScreen.test.tsx:233-234` documents it as "What the server sends
  when no season has closed yet". The server now sends `null`, and the shared
  type (`prize-claim.types.ts`) is `number | null`. The cases built on it (lines
  302, 326, 384, 559) therefore test an answer the server no longer gives. The
  real `null` answer is untested (RG-5). The screen comment at
  `LeaderboardScreen.tsx:152` ("and 0 winners") is stale in the same way.

### BV-2 - The `mask-stream` wiring checks are source-text assertions

- `mask-stream.test.mjs:73-85` matches the `.sh` text with a regex. Under the
  rule, that does not count as a test.
- Smallest regression it misses: `"${UE}:"` is dropped from `MASKS`. The regex
  requires only `"$P" "$PE"`, so the username then reaches the output unmasked,
  and the test passes. The filter's own behaviour (`maskLine`, `parseSecrets`,
  the end-to-end pipe) is properly tested.
- Noticed, outside this lens: `mutate-changed.sh` builds `MASKS` from `"${UE}:"`
  without the empty-username guard that `test-db-local.sh` has. An empty
  `MONGO_ROOT_USERNAME` makes the mask `:`, which masks every colon in the
  Stryker output.

### BV-3 - The index tests explain a copy of the query, not the service's query

- `owed-order-points.integration.spec.ts:344-372` and
  `order-completion-retry.integration.spec.ts:527-533` run `.explain()` on a
  hand-written `find`. The services run `payKind`'s `find` and
  `leaseDueOrderCompletions`' `aggregate` `$match`.
- Smallest regression it misses: the service's filter or sort drifts from the
  copy (for example `payKind` sorts on another field, or the lease `$match`
  reads another path). The service then scans, and the copy still shows IXSCAN.

## Read and sufficient (no gap)

- Season close: lease, takeover, resume from `lastAccountId`, release on
  failure, guarded close, drafts dropped on close, ACTIVE-only ranking across
  every `UserStatus` plus a missing user, prize-elected notice ranks, and more
  than one batch (`season-standings.integration.spec.ts` 593-682, 817-853,
  950-1062, 1542-1747, 1823).
- `assertSeasonDates`: past start (en/fr/ar), overlap with
  DRAFT/ACTIVE/BALLOT_OPEN, touching end dates, a season that closed early,
  patch of start and of end, and self-exclusion
  (`season-field-locks.integration.spec.ts` 477-609).
- Tally cap and `tallyLastError` stored (778-812); `tallyStartedAt` against
  `updatedAt` (721-776).
- Winner notice: PUSH_UNAVAILABLE retried and expired at the window end; sweep
  backoff and newer seasons reached (`season-winner-notice.integration.spec.ts`
  692-813); `nextSweepAt` unit test.
- Loyalty `completionPending` retry, parking, leases, referrals; owed-order
  sweep (statuses, window bounds, paging, idempotence, legacy rows); streak
  season restart for login and purchase (`isNewSeason` null and undefined
  paths).
- Reviews: create after commit (listener throws, read-back fails); string
  orderId and null `isDeleted` duplicates; cascade restore against the index;
  migration 20261026-01 (ObjectId conversion, `isDeleted`, deletion, recompute,
  rerun, past one batch); owner-notice sweep backoff.
- Offers: SUSPENDED judged past its window, restore keeps SUSPENDED,
  reactivation by role, reserve and cancel-reservation stock sync and codes,
  total-quantity status judging, bulk `BULK_ACTION_INTERRUPTED` (unit and
  integration), web reason mapping and the badge.
- Web `actionErrorToast`: the unit test plus a real Toaster at all three sites
  (merchant: all 6 actions; admin bulk: hide and delete; voting save), in
  en/fr/ar.
- Web PrizeBuilder category guard; voting payload types are type-only
  (compiler-enforced, not reported).
- RabbitMQ removal: `event-bus-listener-parity.spec.ts` (unit run, real
  EventEmitterModule, module registration). The deleted users listeners were
  registered in no module on master.
- AppModule boot spec runs in CI `test:db` with Redis; `envFilePath` is
  relative, so the cwd isolation holds.
- Push `INVALID_TARGET` (`email-recipient.integration.spec.ts`, email and push,
  including the 12-character id).
- `MIN_BAGS_FOR_DISCOUNT`: backend imports it from shared; mobile
  `prizeTiers.test.ts` pins it and tests the boundary.

## Closed (2026-12-06 audit)

Raw review output; its findings were folded into
`review-followups-2-2026-10.md`.
