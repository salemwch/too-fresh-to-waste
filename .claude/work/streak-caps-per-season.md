---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && streak + loyalty test:db specs &&
  pnpm build:deps && pnpm --filter @foodwaste/mobile type-check && pnpm --filter
  @foodwaste/mobile test && pnpm --filter @foodwaste/web type-check
---

## Intent

The loyalty streak caps reset per 6-month season (the `VotingCycle`), not per
UTC calendar month. A user can earn up to 120 login-streak points and up to 6
purchase-streak bonuses per season (was 20 points and 1 bonus per month). The
earning rules themselves do not change: +2 pts/day on streak days 1-10, and 10
pts for 15 bags inside a 15-day window.

## Constraints

- Season = `VotingCycle` (`docs/plans/cycle-lifecycle-scenarios.md` §4.1: a
  fixed 6 months). The season-end points reset of §4.3 is NOT built and is not
  part of this change.
- `required` does nothing for stored documents: every new prop has a `default`
  and an explicit `type:`.
- Expand/contract: installed app versions read `pointsEarnedThisMonth`,
  `maxPointsPerMonth`, `completedThisMonth`. They stay in the response, filled
  with the season values, until no supported app reads them.
- The old DB fields (`loginStreak.pointsEarnedThisMonth`,
  `loginStreak.monthlyResetDate`, `purchaseStreak.completedThisMonth`,
  `purchaseStreak.monthlyResetDate`) stay in place and are no longer written.
- Points are currency: a purchase-streak bonus is paid at most once per
  completion, also under concurrent pickups.

## Tasks & Acceptance

- [x] Spec file (this)
- [x] Integration spec
      `src/loyalty/__tests__/streak-season-caps.integration.spec.ts` seen
      failing on the unpatched service (20 of 21 red; the one green is the
      existing 24h login guard, kept as a regression case)
- [x] Schema: `LoginStreak.pointsEarnedThisSeason` / `seasonStartDate`,
      `PurchaseStreak.completionsThisSeason` / `seasonStartDate`, defaults
- [x] `GamificationService`: season lookup, login cap per season, purchase cap
      per season with an atomic claim, window restart on award, exact transition
      from the ledger, stats with new + deprecated fields
- [x] Every TestingModule / constructor call that builds `GamificationService`
      gets the `VotingCycle` model
- [x] `packages/shared` types; mobile `StreakCard` + `useLoginStreak`; copy in
      en / fr / ar; web test fixture
- [x] Mutation check: cap value, reset condition, window restart, transition
      carry-over, concurrency
- [x] Gate (backend check:ts, eslint, prettier, loyalty unit + integration
      suites, admin-user-cascade; build:deps; mobile type-check, lint, full
      test; web type-check and loyalty tests)
- [x] Follow-up review items 1-10 (2026-10-24): fixes, HEAD run, mutations
- [x] Adversarial review (`.claude/rules/adversarial-review.md`), one agent per
      lens

## Decisions

- 2026-10-24 (owner): "Per season, same totals". The login-streak cap and the
  purchase-streak bonus reset only when a new season starts, with the totals
  scaled to the season: max 120 login-streak points per season (was 20 per
  month) and up to 6 purchase-streak bonuses per season (was 1 per month).
  Everything else about the streaks is unchanged.
- 2026-10-24: season boundary = `cycleStartDate` of the most recent
  `VotingCycle` whose `cycleStartDate <= now`, any status. Between seasons the
  last season keeps counting, so the reset lands when the next season starts
  (with the big prize). No cycle at all = no reset: the counters run from the
  beginning of the ledger (stored as `seasonStartDate = 1970-01-01`, the "no
  season yet" key) until the first season starts.
- 2026-10-24: a counter is recomputed from the points ledger (`pointsHistory`)
  whenever its stored `seasonStartDate` differs from the current season's start,
  not only on the first touch after deploy. That one rule makes the deploy
  transition exact (points already earned since the season started count), and
  also stays exact when a cycle is created with a start date in the past or a
  DRAFT cycle is deleted.
- 2026-10-24: ledger evidence. `reasonCode` (`DAILY_LOGIN_STREAK`,
  `PURCHASE_STREAK`) exists only since 13252cf7 (2026-10-23) and older rows are
  not backfilled. The English `reason` text has been the same since the initial
  commit (9336a782): `Daily login streak - Day <n>` and
  `Purchase streak completed: <n> bags in 15 days`. A row counts when
  `type === 'earned'` and either its `reasonCode` is the streak code, or it has
  no `reasonCode` and its `reason` matches that text exactly. An admin
  adjustment carries `ADMIN_ADJUSTMENT` and never counts. `pointsHistory` is
  append-only and never trimmed (only `$push`, no `$slice`, no archive), so the
  ledger is complete. Login points are summed from `amount` (what was paid), so
  the cap check is `points + 2 <= 120` and can never exceed 120.
- 2026-10-24: purchase streak deploy transition also moves the 15-day window.
  The old code let bags keep growing past 15 after the month's bonus. If the
  latest purchase-streak ledger row falls inside the stored window, the window
  restarts at that award with the bags counted after it
  (`bagsThisPeriod - bags at award`, from `reasonParams.bags` or the number in
  the legacy text). Without this, the first pickup after deploy would pay a
  second bonus for bags already rewarded.
- 2026-10-24: when a new season starts (stored season set and different), the
  purchase window restarts (bags 0), as the monthly reset did, so bags saved in
  the previous season cannot pay the new season's first bonus.
- 2026-10-24: the purchase streak is written in atomic steps, never as a
  read-modify-write of the whole sub-document: (0) season change, guarded on the
  stored `seasonStartDate`; (1) expired-window reset, guarded on
  `periodStartDate`; (2) `$inc` of the bags; (3) the claim, a conditional update
  that matches only `bagsThisPeriod >= 15`, `completionsThisSeason < 6` and the
  current season, and sets the bags back to 0. Only one concurrent claimer can
  match, and only the one that modified the document pays. Rejected: optimistic
  compare-and-set with retries (a burst of pickups for one account exhausts the
  retries and drops bags); an aggregation-pipeline update (the same rules
  written twice, once in the pipeline and once in JS to learn whether an award
  happened).
- 2026-10-24: season lookup is one `findOne` with a projection, `sort` on
  `cycleStartDate` and `lean`. No index covers `cycleStartDate`; the collection
  holds about two documents a year, so the scan and in-memory sort are
  negligible. Not added to the schema on purpose. The login path runs it only
  after the 24-hour guard, so a repeat login costs nothing extra.

- 2026-10-24: the claim filter also re-checks the cap and the season, not only
  the full window. A plain race reaches those only when another claim and a
  refill land between this request's count and its claim, so the spec stages
  that interleaving (the competing write lands just before the claim) to pin
  both guards.
- 2026-10-24: the old monthly DB fields are no longer written. On a rollback,
  the previous version reads its stale `monthlyResetDate`, resets the month and
  caps at 20 per month again; no data is lost and nothing is paid twice beyond
  what the monthly rule allowed.
- 2026-10-24: `GET /loyalty/gamification` has no response DTO (the controller
  returns the service object), so the deprecation is in the shared type's JSDoc
  and the service comments, not in `@ApiProperty` descriptions.

### Follow-up review, 2026-10-24

- 2026-10-24, correction to "season boundary ... any status" above: a DRAFT
  cycle is never a season start. DRAFT is the only status that means the season
  never started (`src/voting/voting.service.ts`): `createCycle` stores DRAFT
  (:119), its `cycleStartDate` is editable only while DRAFT (:144-164), only a
  DRAFT can be deleted (:199-202), and `activateCycle` is the one way out of it
  (:222-225, to ACTIVE). Every other status is reached from ACTIVE (BALLOT_OPEN
  :270, TALLYING :299, COMPLETED :449, EXPIRED :327-337) or from those (ARCHIVED
  :374-379), with the start locked. So the lookup is `status: { $ne: DRAFT }`;
  an ended season (any non-DRAFT status) still counts until the next one starts.
  Rejected: ACTIVE-only (between seasons the caps would reset early, and a
  season in BALLOT_OPEN / TALLYING would stop counting).
- 2026-10-24, correction to the atomic-steps entry above ("sets the bags back to
  0"): the claim now does `$inc bagsThisPeriod: -15`, so the bags of the paying
  pickup beyond 15 carry into the next window (14 + 4 pays, leaves 3). The claim
  still re-checks `bags >= 15`, the cap and the season in its filter, so
  concurrent claims cannot both match the same 15 bags; the concurrency cases
  now assert the exact leftover (two pickups: 1 bag; burst of 12 x 5: 59 bags),
  not a range.
- 2026-10-24: if `addPoints` throws after the claim, the claim is kept first (so
  two requests can never both pay) and then undone exactly, in one atomic
  pipeline update: +15 bags, completions -1, total -1, and the window start
  restored only if it is still the value the claim wrote (a later window another
  request opened since is kept). It logs the user id and the amount at error
  level and rethrows, so the caller sees the failure and the next pickup pays
  the bonus. The claim returns the document before it (`new: false`) to know the
  previous window start. Rejected: paying first and claiming after (a failed
  claim would leave points paid with no slot used, and two requests could both
  pay); a transaction (the listener's other awards are not in one, and the undo
  is exact without it).
- 2026-10-24: `periodStartDate` only ever moves later. Steps 1 and 3 write it
  with `$max`, so a request whose `now` is older than a window another request
  already opened cannot move it back. In step 1 the filter already guarantees it
  (it matches only a start older than the cutoff), so `$max` there is
  belt-and-braces: mutation B4b below survives for that reason.
- 2026-10-24: a pickup is judged in the season it completed in. The listener
  passes `completedAt` to `updatePurchaseStreak`; if that time is before the
  current season's start (an event processed after the boundary), the bags are
  not counted into the new season and a warning with the user id and both times
  is logged. Its bags are not added to the previous season either: that season's
  counter has already been replaced and paying into it now would pay a bonus in
  a season that is over. An unreadable completion time counts as now.
- 2026-10-24: the stored login counter is self-validating. Each paid login
  writes `loginStreak.seasonCountedAt = now` in the same update that writes
  `lastLoginDate`; the counter is trusted only when it is this season's AND
  `seasonCountedAt === lastLoginDate`. A previous version (rollback) that pays a
  login moves `lastLoginDate` and pushes a ledger row without touching the
  counter, so after the roll-forward the mismatch makes the next login recount
  from the ledger. This corrects the rollback entry above, which covered only
  the rollback and not the roll-forward after it.
- 2026-10-24: the purchase side needed no new field. Proven on the replica set
  with a model built from the old schema on the same collection: the previous
  version's whole-sub-document write of `purchaseStreak` drops `seasonStartDate`
  and `completionsThisSeason` (Mongoose strict casting of the sub-document), so
  the next pickup sees no stored season and recounts the bonuses from the
  ledger. The spec case pins it.
- 2026-10-24: mobile against an old backend (failed release step, rollback):
  every read of a season field falls back to the deprecated month field, then 0
  (`features/loyalty/utils/streakSeason.ts`), in `StreakCard` and in both
  optimistic updates of `useLoginStreak`. The four season fields of
  `GamificationStats` became optional in `packages/shared` for that reason.
- 2026-10-24: once `completionsThisSeason >= maxCompletionsPerSeason`, the
  mobile purchase row shows `loyalty.purchaseStreakSeasonDone` instead of "+10
  pts bonus" (en "All bonuses earned this season", fr "Tous les bonus de la
  saison sont obtenus", ar "حصلت على كل مكافآت هذا الموسم"). No number, so no
  plural forms. Copy only, no new design value. When the season fields are
  absent (old backend) the usual line is shown.
- 2026-10-24: the spec run against the unpatched service (`git show HEAD:`
  swapped in, restored byte-identical, checked with `cmp`): 30 of 32 fail. The
  two that pass are named and commented as guards: "two logins at the same
  moment pay once (regression guard: the 24h guard predates the season caps)"
  and "a pickup that completed in the current season counts, however late it is
  processed (guard against over-refusing)". The listener spec against the HEAD
  listener: 2 of 2 fail (no completion time passed).
- 2026-10-24: against the phase-1 version of this change, 10 of 32 failed before
  these fixes (both concurrency cases with exact counts, both staged claims, the
  burst, DRAFT, addPoints throwing, overflow, window moving back,
  previous-season pickup, rollback login); the rollback-purchase case passed by
  design (see above).
- 2026-10-24, mutation results for the follow-up fixes (one at a time, file
  restored and `cmp`-checked after each):
  - B1 drafts count as a season start: DRAFT case red.
  - B2a undo does nothing / B2b undo keeps the claimed window / B2c no rethrow /
    B2d log without the user id: the addPoints-throws case red in each.
  - B3 claim empties the window instead of `-15`: 5 red (two pickups, burst,
    addPoints throws, overflow, window moving back).
  - B4a claim `$set` instead of `$max`: window-moving-back case red.
  - B4b step 1 `$set` instead of `$max`: survives, equivalent mutant (the filter
    only matches a start older than the cutoff, so `now` is always later).
  - B5a completion time ignored: previous-season pickup case red. B5b listener
    drops `completedAt`: listener spec 2 of 2 red.
  - B6a counter trusted without `seasonCountedAt`: rollback-login case red.
  - B6b login stops writing `seasonCountedAt`: survives, equivalent in output.
    Without it every login recounts from the ledger, which `recordDailyLogin`
    has already loaded with the account and which is exact (append-only, never
    trimmed), so the result is the same; the stored counter is a cache.
  - Mobile M7a/M7b (no month fallback for points / cap): the old-backend
    StreakCard case red in en, fr, ar (M7a also the hook case). M7c / M7d (the
    hook's gamification / account cache adds to the raw season field): hook case
    red. M8a (done state never shown) and M8b (`>` instead of `>=`): the done
    case red in en, fr, ar. M8c (unknown reads as done): the old-backend case
    red in en, fr, ar.

### Verification-gap lens, 2026-10-24

Each gap got a real-MongoDB case (or a web test) that fails under the named
mutation and passes on the code; every mutated file was restored and checked
with `cmp`.

- 2026-10-24: expired 15-day window. New cases "a pickup more than 15 days after
  the window opened starts a new window from that pickup" and "the first pickup
  of a new account opens its window". The stored `periodStartDate: null` side is
  reachable: the prop has no schema default, so an account made by
  `loyaltyModel.create` stores none. Mutation G1 (the step never fires): 2 red.
- 2026-10-24: odd login totals. Before ee2ea4b5 login awards went through the
  tier multiplier (`Math.floor(2 * 1.5) = 3` at Gold, 9336a782
  `loyalty.service.ts`), so a recount can be odd. New case "at 119 points the
  next login pays nothing: the season never passes 120" (39 legacy rows of 3
  plus one of 2). Mutation G2 (`points < 120`): 1 red.
- 2026-10-24: step 0 run twice at once. New staged case "a pickup that read the
  old season does not wipe the bags another pickup counted in the new one" (a
  whole pickup lands just before this request's season-change write) and a
  parallel case over 8 accounts, "two first pickups of a new season, run in
  parallel, count every bag once" (exact bags 1, completions 1; the spec ran 3
  times green). Mutation G3 (no stored-season filter): both red.
- 2026-10-24: the undo keeps a later window. New case "keeps a later window
  start that another pickup wrote before the undo" (the `addPoints` spy writes
  the later start, then throws). Mutation G4 (always restore): 1 red.
- 2026-10-24: a cycle activated before its start date. `activateCycle` has no
  date check (`voting.service.ts` :222-225), so an ACTIVE cycle starting in the
  future is reachable. New cases "does not reset the login cap before it starts"
  and "does not reset the purchase bonuses before it starts". Mutation G5 (no
  `cycleStartDate <= now` bound): 2 red.
- 2026-10-24: web adopts the season-done line. The merchant loyalty page's
  purchase card showed "N days left" after the sixth bonus. It now shows
  `dashboard.loyalty.gamification.seasonDone` (same copy as mobile in en / fr /
  ar) when `completionsThisSeason >= maxCompletionsPerSeason`, through
  `apps/web/src/lib/streak-season.ts`, which mirrors mobile's helper: both
  season fields absent (old backend) reads as unknown and keeps the usual line.
  The key sits in the existing `dashboard` namespace, so no `*_NAMESPACES`
  change. Tests in `loyalty-sections.test.tsx` in en / fr / ar: 6 of 6 shows
  done, 5 of 6 counts down, no season fields counts down. Mutations W1 (never
  done), W2 (`>`), W4 (page ignores the helper): the done case red in all three
  locales; W3 (unknown reads as done): the old-backend case red in all three.

### Deletion-check lens, 2026-10-24

- 2026-10-24: a redelivered `order.completed` counted its bags again. The
  listener calls the streak even when `addPoints` skips a duplicate order (it
  logs and returns), and the old monthly flag had held that to one bonus a
  month; at 6 a season it no longer did. Fixed at the source with a per-order
  marker on the order's own ledger row: `addPoints` writes
  `streakBagsCounted: false` on an `ORDER_PICKUP` / `ORDER_DELIVERY` row, and
  step 2 of the streak `$inc`s the bags only under
  `pointsHistory: { $elemMatch: { orderId, streakBagsCounted: false } }`,
  flipping it to `true` in the same update (one document, so atomic). The
  listener passes `event.orderId`. Rejected: having `addPoints` report whether
  it recorded a new row and gating the streak on it. That leaves a real window:
  if the first delivery stops after the points commit and before the streak
  update (process exit, a throw in `updateFriendBagCount`), the broker's
  redelivery finds the points already paid and would skip the streak, losing the
  bags. The marker closes it: the redelivery still finds the row unmarked and
  counts once. Rows stored before this change carry no marker; their bags were
  counted then, and an absent marker never matches, so a late redelivery of such
  an order counts nothing (never pays twice).
- 2026-10-24: a stored `purchaseStreak: null` broke every dotted-path update
  ("Cannot create field 'bagsThisPeriod' in element {purchaseStreak: null}"),
  and the listener swallowed the error, so the account never counted again. The
  previous version's whole-sub-document write had repaired it. Now the first
  step repairs a null parent under a `$type: 'null'` filter (a concurrent repair
  is a no-op), leaving the season unset so the bonuses are recounted from the
  ledger. `totalStreaksCompleted` restarts at 0, as the previous repair did.
- 2026-10-24: stale text fixed: mobile `loyaltyService.recordLoginStreak` JSDoc
  (120 per season), `loyalty.md` test list (per-season cap), the stats comment
  above `bagsThisPeriod: Math.min(...)` (the stored count passes 15 only once
  the season's bonuses are used up or just before a claim), the mobile dev mock
  now sends the season fields next to the deprecated ones, and the
  `point-reason-codes` fixture no longer seeds month fields nothing reads.
- 2026-10-24: tests, all failing first on the code before these fixes and
  passing after: "the same event processed twice counts its bags once and pays
  no second bonus", "the in-process event and the broker copy, processed at the
  same moment, count the bags once", "a redelivery after the points were paid
  but before the streak counted them counts the bags", "a redelivery of an order
  paid before the marker existed does not count its bags again" (all through
  `OrderEventsListener` on the replica set), and "is repaired, and the pickup
  counts with the season recounted from the ledger". Mutations: L1a (step 2
  ignores the marker) 4 red; L1b (listener passes no orderId) 4 red; L1c
  (`addPoints` writes no marker) 3 red; L2 (no repair) 1 red.

### Review points, login null, once-per-order effects, 2026-10-24

- 2026-10-24: review points were never paid for a picked-up order. Confirmed on
  the replica set before any fix: `awardReviewPoints` claims the review
  (`reviewTracking.reviewedOrderIds`, `totalReviewsCount`, `totalReviewPoints`
  all move), then calls `addPoints` with the order's id, and `addPoints` refused
  any second row carrying that id (`pointsHistory.orderId $ne`). The order's own
  pickup or delivery row already holds it, so the review row was logged as a
  duplicate and skipped, and `awardReviewPoints` still answered `awarded: true`.
  History: the initial commit (9336a782) already passed the order id; the atomic
  `$ne` guard (daa70442, 2026-08-07) kept the same semantics as the in-memory
  check before it. So every review of a picked-up order since review points were
  wired up has gone unpaid.
- 2026-10-24: fix, in `utils/order-points-row.util.ts`: the duplicate guard keys
  on the order AND the kind of row (`sameKindAs`): order completion
  (ORDER_PICKUP / ORDER_DELIVERY, or a legacy row with no code whose text is not
  the review text) and review (REVIEW_SUBMITTED, or the legacy review text) are
  separate awards, each paid once per order. Every other caller that passes an
  order id was checked: only the listener (order completion) and the review do;
  welcome, both referral bonuses, login and purchase streak pass none, and
  nothing outside src/loyalty calls `addPoints`; the admin `AddPointsDto` takes
  an optional one under ADMIN_ADJUSTMENT, which is now its own kind (an
  adjustment on an order no longer collides with the order's points). Rejected:
  a synthetic review id as `orderId` (the review row would lose its link to the
  order the apps show).
- 2026-10-24: `isOrderCompletion` (counts an order and its bags) is now by code,
  not `!!orderId`: once the review row exists it carries an order id too, and
  would have counted a second order and its bags. For the same reason the three
  `VotingService` bag aggregations and the load-test invariant match only
  order-completion rows (`ORDER_COMPLETION_ROW_MATCH`).
- 2026-10-24: backfill, described, not written. Owed per account: 10 x (reviews
  claimed) minus 10 x (review rows in the ledger), i.e.
  `reviewTracking.totalReviewPoints - 10 * count(rows of review kind)`. Per
  order: the user's reviews (reviews collection, by `userId` and `orderId`) with
  no review-kind row for that order; `reviewedOrderIds` alone is capped
  (`LOYALTY_REVIEWED_ORDER_IDS_MAX`), so the reviews collection is the per-order
  source and the total is the cross-check. A migration would append one
  REVIEW_SUBMITTED row per such order with `$inc` of the three point totals,
  under the same `$not $elemMatch` per-kind filter so a rerun adds nothing, and
  no tier multiplier (`bypassMultiplier`). Needs an owner call first (crediting
  months-old reviews moves leaderboard and tiers), and a read-only production
  count of the gap before deciding.
- 2026-10-24: `loginStreak: null` repaired the same way as `purchaseStreak`:
  `recordDailyLogin` sets a fresh object under a filter on the null, so a
  concurrent repair is a no-op; the season stays unset, so the season's points
  are recounted from the ledger. Before the fix the dotted login update threw
  "Cannot create field 'currentStreak' in element {loginStreak: null}".
- 2026-10-24: every other effect of `order.completed` now counts once per order.
  One atomic claim per order and effect, each in the same write or transaction
  as its effect, so a crash between effects leaves the rest to the redelivery:
  - friend and business referral counts: the referral entry records
    `countedOrderIds`; the `$inc` matches only when the order is not in it and
    pushes it in the same update. When the order was already counted but the
    referral is still pending (the process stopped between the count and the
    completion), the entry is re-read and the completion claim runs, so the
    bonus is still paid, once. Bounded: counting stops when the referral leaves
    PENDING.
  - community bag goal and season bag progress: the order's points row lists
    `orderEffectsPending: ['communityGoal', 'seasonBags']`; each effect runs a
    transaction that `$pull`s its name (`LoyaltyService.claimOrderEffect`) and
    applies its `$inc`, so both commit or neither. No active goal aborts the
    transaction (the claim is not taken), the default goal is created and the
    count retried, as before. Rows stored before this change have no list: a
    redelivery of such an order counts nothing, which is right because it was
    counted when first processed.
  - merchant leaderboard score (Redis): a Lua script sets
    `leaderboard:merchant:counted:<orderId>` with NX and a 7-day TTL and only
    then `ZINCRBY`s, atomically. The cache is rebuilt from orders when its warm
    flag expires anyway. Rejected: "skip the effects when `addPoints` was a
    duplicate" (a delivery that stopped after the points would never finish the
    rest), and one claim for all effects (a crash after the first would lose the
    others).
- 2026-10-24: tests. `loyalty/__tests__/order-once.integration.spec.ts` (9
  cases, real replica set and Redis, through `OrderEventsListener`) and one new
  case in the streak spec. On the code before these fixes 9 failed: the login
  null case, the three review cases, the two "processed twice / at the same
  moment" cases, the stopped-part-way case and both referral recovery cases.
  "does not count as bags saved toward the season" passes on the old code only
  because the review row was never written; it guards the voting aggregation.
  Mutations, each restored and checked with `cmp`: M1 dedup on the order alone 3
  red; M2 any order-id row counts an order 3 red; M3 season aggregation reads
  every order-id row 1 red; M4 no login repair 1 red; M5/M6 the referral count
  does not record the order 4/3 red; M7/M8 no re-read of a counted order 1/1
  red; M9 goal ignores its claim 3 red; M10 season ignores its claim 3 red; M11
  Lua without NX 3 red; M12 no pending effects written 3 red.
- Note: `orderEffectsPending` (ledger row) and `countedOrderIds` (referral
  entries) are stored fields, so they appear in the account response like
  `streakBagsCounted`. Not in the shared type or the OpenAPI schema; the apps
  ignore them.

### PR note: what installed app builds show

Installed mobile builds (HEAD before this change and older) read the deprecated
month names, which now carry season values:

- Login row: "+2 pts/day • 46/120 pts month" (fr "... 46/120 pts ce mois-ci", ar
  "... 46/120 نقطة هذا الشهر"). The numbers are this season's, the word says
  month.
- Purchase row: "N days left • +10 pts bonus" even after the season's sixth
  bonus, when no bonus can be paid until the next season.

Nothing is paid wrongly; the labels are wrong until the user updates.

- 2026-10-24 (owner): the backfill above is written, crediting balance and
  lifetime points (so tiers move) once per reviewed order, and the current
  season only for reviews written in it. Closed seasons' rankings stay as they
  were decided. Rejected: no backfill (past reviewers stay unpaid); a full
  backfill rewriting closed seasons (prizes were already decided on them).

### Corrections from the claims check, 2026-10-25

Earlier entries stay as written; these correct them.

- L3-1 corrects Constraints "every new prop has a default": `streakBagsCounted`
  deliberately has none. Absent has to mean "already counted", because
  `$elemMatch ... streakBagsCounted: false` never matches an absent field, so
  rows written before the field existed are never counted twice.
- L3-2 corrects "the old monthly DB fields are no longer written" (Constraints
  and the 2026-10-24 entry). The service never `$set`s them, but the schema
  keeps `default: 0` / `default: false` on whole sub-documents, so every new
  account and every null-parent repair still stores `pointsEarnedThisMonth: 0`
  and `completedThisMonth: false`. They are no longer _updated_, which is what
  the rollback reasoning needs.
- L3-3 corrects the rollback entry ("nothing is paid twice beyond what the
  monthly rule allowed"). The old version reads a month counter this version
  never moved, so after a rollback it can pay up to its full 20 points / 1 bonus
  for that month on top of what this version already paid in it (up to 120 / 6
  per season). Bounded by one month's old allowance; accepted, since a rollback
  is an incident path, not a normal one.
- L3-4 corrects Intent "the earning rules do not change". The claim takes 15
  bags out and keeps the rest, so bags above 15 carry into the window that opens
  at the claim, and one bonus can count bags bought up to about 30 days apart.
  This is the behaviour chosen in the follow-up review; the Intent sentence was
  not updated with it.

## Open questions

- Non-blocking: a DRAFT cycle with a past `cycleStartDate` counts as a season
  start (the brief says any status). Recounting from the ledger keeps the
  counters exact if the draft is later deleted, but users see their counters
  move while the draft exists.
- Non-blocking: no cycle at all means lifetime caps (120 points, 6 bonuses)
  until the first season starts.
- Non-blocking: the mobile purchase-streak row still shows "+10 pts bonus" when
  the season's 6 bonuses are used up; showing `completionsThisSeason` /
  `maxCompletionsPerSeason` there is a design decision (DESIGN.md §20).
- Non-blocking: at a season boundary, a login paid in the last milliseconds of
  the old season writes its ledger row just after the new season started; a
  recount then counts it in the new season too (one 2-point award at most).
- Non-blocking, pre-existing: an `order.completed` event delivered twice adds
  its bags to the purchase streak twice (the points award is idempotent per
  order, the streak is not).
- Contract step (later release): drop `pointsEarnedThisMonth`,
  `maxPointsPerMonth`, `completedThisMonth` from the response once no supported
  app version reads them, then `$unset` the four old DB fields in a migration.

### Added 2026-10-24 (follow-up review)

- Resolved 2026-10-24 (correction to the first open question above): DRAFT
  cycles are no longer a season start; see Decisions.
- Resolved 2026-10-24 (correction to the "+10 pts bonus" question above): the
  row shows a season-done line once the 6 bonuses are paid; see Decisions.
- Open, not built: with no cycle at all, the caps run over the whole history
  (120 points and 6 bonuses for life) until the first season starts. Needs an
  owner call: accept, or fall back to a calendar window when no cycle exists.
- Open, not built: installed app versions label the season numbers as a month,
  for example "46/120 pts month" (they read the deprecated month names, which
  now carry season values). Fixed only by those users updating; a forced minimum
  version would be the lever.
- Open, observation: `recordDailyLogin` loads the account with its full
  `pointsHistory` on every login (it predates this change). The ledger is
  append-only and uncapped, so that read grows with the account's history.

### Added 2026-10-24 (deletion-check lens)

- Open, pre-existing, not changed: a redelivered `order.completed` still repeats
  the listener's other side effects after the points: the friend referral bag
  count, the merchant's business-referral order count, the community bag goal,
  the season bag progress and the merchant leaderboard score. Only the purchase
  streak is now exactly-once per order.
- Open, unverified hypothesis: `awardReviewPoints` calls `addPoints` with the
  order's id, and `addPoints` refuses any second row with an `orderId` already
  in the ledger, which the order's own points row already holds. If so, review
  points for a picked-up order are logged as a duplicate and never paid while
  the review counters still move. Not reproduced here; needs a real-MongoDB case
  before any fix.
- Note: `streakBagsCounted` is a field on the stored ledger row, so it appears
  in the account response's `pointsHistory`. It is not in the shared type or the
  OpenAPI schema, and the apps ignore it.

### Added 2026-10-24 (review points, once-per-order effects)

- Resolved 2026-10-24 (the two deletion-check items above): review points are
  paid once per review, and every effect of a redelivered `order.completed`
  counts once per order; see Decisions.
- Open, needs an owner call: backfilling the review points never paid (see
  Decisions for the computation). Nothing is written yet.

### Added 2026-10-24 (backfill decided)

- Resolved 2026-10-24 (the backfill question above): owner chose to credit
  balances and lifetime points, not closed seasons. Written as the data
  migration `20261024-01-review-points-backfill` (registry, idempotent,
  batched), proved by
  `database/__tests__/review-points-backfill.integration.spec.ts` on a replica
  set. Tracked in `structured-reviews.md`.

### Adversarial review (2026-10-25, four lenses, one agent each)

Collected before any fix (`.claude/rules/adversarial-review.md`, "review once,
fix in one wave"). Agent notes: session scratchpad `lens1..4-streak.md`.

To fix in this PR:

- [x] L1-1 Purchase bonus: `addPoints` can throw after its ledger row is written
      (`afterPointsCredited` -> `checkAndAwardBadges`); the catch then undoes
      the claim although the points were paid, so the next pickup pays again.
- [x] L1-4 Login: same shape: `addPoints` throws after the atomic login update,
      the stored season counter holds 2 points never paid.
- [x] L1-2 The purchase undo has no season filter: a new season's step 0 in
      between makes it lower the new season's `completionsThisSeason` (to -1)
      and add 15 bags to the new window.
- [x] L1-3 `updatePurchaseStreak` throwing is swallowed by
      `processOrderLoyalty`: the later effects of that order (business referral
      count, community goal, season bag progress, merchant leaderboard) are
      skipped and nothing redelivers it.
- [x] L1-8 Mobile `StreakCard` login row has no capped state ("2 points daily -
      120/120"), unlike the purchase row.
- [x] L3-1/2/3/4 Claims to correct (append-only corrections, not rewrites):
      `streakBagsCounted` deliberately has no default; the old month fields are
      still written as schema defaults on new accounts (no longer _updated_); a
      rollback can pay a month's 20 / 1 on top of what this version paid; bags
      carry over into the next window after a claim.
- [x] L3-5/6 Code comments: the stats comment on "passes 15 only once..." is
      wrong (one claim per call, undo); the `voting.service.ts` line citations
      are stale (cite symbols, not lines).
- [x] L3-8 Two review specs build `GamificationService` with `{}` as the season
      model: give them the real model.
- [x] L4-1 Tests at streak days 9, 10, 11 (+2, +2, 0).
- [x] L4-2 A BALLOT_OPEN and a TALLYING season count as the current season.
- [x] L4-3 Window boundary at 14 / 15 days and `daysRemaining` after elapsed
      days.
- [x] L4-4 A delivered order counts toward the purchase streak once.
- [x] L4-5 Through the listener: a pickup of the previous season processed late
      counts in its own season (`completedAt`, not now).
- [x] L4-6 Pin the fr / ar "this season" wording literally, not from the same
      locale source.

Known or owner calls (not fixed here):

- L1-5 Season boundary: a login or bonus decided under season S1 and stamped
  after S2 starts counts in both (already an open question above).
- L1-6 / L3-7 A back-dated or overlapping season, and seasons of any length: the
  cap period runs from one non-DRAFT `cycleStartDate` to the next and ignores
  `cycleEndDate`; nothing enforces 6 months. Owner: should `CreateCycleDto`
  refuse a start before the previous season's end?
- L1-7 An unbroken daily streak earns only on days 1-10, so a daily user earns
  20 of the 120 per season unless they miss a day. Checked against `ec542832^`:
  the monthly code did the same (the day rule never reset), so this is the
  unchanged earning rule, not a regression. Owner: should the day count restart
  each season (or each 10 days)?
- L2-1 A message queued by the old version and redelivered after the deploy:
  rows without `streakBagsCounted` never count their bags. Past: the change is
  deployed, the window was ~24h.
- L2-2 / L2-3 Lifetime caps with no season, installed apps' month labels:
  already open above.
