---
status: in-review
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local src/donations
  src/loyalty && pnpm --filter @foodwaste/web type-check check:design && pnpm
  --filter @foodwaste/mobile type-check test
---

## Intent

The donation pool never ends and has no calendar. Its five goals run in order
(`TSHIRTS → PANTS → SHOES → CHILDREN_STUDIES → MEDICINE`); a funded goal opens
the next with the overflow, and after MEDICINE the next round starts again at
TSHIRTS. Every completed order puts its share in at all times, including while
no big prize season runs. The pool and the big prize (`voting`) are two
independent systems; nothing in one waits for the other.

## Constraints

- Formula unchanged:
  `subtotal * PLATFORM_FOOD_SHARE * DONATION_RATE_OF_COMMISSION`
  (`orders/utils/order-pricing.util.ts`).
- No GET creates a record (owner, 2026-11-14). Writes may create the next pool.
- Do not modify production data. Any stored pool left in a wait state is read
  (read-only) first and its handling agreed with the owner before a migration.
- Every pool movement keeps its `platform_transactions` DONATION row (pledge,
  compensating reversal); the ledger and the pools must agree after any race.
- PM2 cluster: two workers can try to open the next pool together.
  `uniq_single_active_pool` decides; E11000 is the losing worker's normal path.
- Expand/contract: the schema field `season` stays (old version still reads it
  during a deploy); copy calls it a round, never a season.
- en / fr / ar copy in the same commit, web and mobile.
- Red first on real MongoDB, then green (`test:db:local`).

## Tasks & Acceptance

- [x] Funding MEDICINE opens TSHIRTS of the next round with the overflow
      (`rotateIfFunded` → `fundGoal` → `openPool`), instead of stopping at
      SEASON_COMPLETE and cutting the surplus. Spec: fund MEDICINE past its
      target → exactly one ACTIVE TSHIRTS pool, round + 1, `currentAmount` =
      overflow; pledged total in the ledger unchanged.
- [x] No pool is created at boot (`initializeDefaultPool` in the constructor) or
      by a read. The donation write path opens the next pool when none is
      ACTIVE, continuing from the newest stored pool (TSHIRTS round 1 only on an
      empty collection). Spec: empty DB → first donation creates TSHIRTS round
      1; newest pool funded MEDICINE round 3 → TSHIRTS round 4.
- [x] `createDonation`'s `$inc` matches `status: ACTIVE`. On a miss (the pool
      was funded between read and write) it re-reads the ACTIVE pool and applies
      there, in the same transaction. Spec: two concurrent donations that cross
      the target → no money lands on the FUNDED pool, the overflow is in the
      next one, ledger total = sum of donations. (Corrected 2026-11-18: a miss
      opens the next pool (`openNextPool`) in the same transaction; a concurrent
      funding is a write conflict, and the transaction retries.)
- [x] `LoyaltyService.donatePoints` stops reaching into
      `donationsService['donationPoolModel']`. A `DonationsService` method does
      the points debit, the pool credit and its ledger row (platform-funded) in
      one transaction; the rotation runs after the commit (corrected
      2026-11-18). Spec: a points donation that crosses the target rotates; a
      failed pool write leaves the points and the pool as they were.
- [x] A stored pool still SEASON_COMPLETE (the old wait) is continued by the
      next write as a funded MEDICINE, only when no ACTIVE pool exists
      (corrected 2026-11-18, see the blocking open question). `findShownPool`
      keeps its SEASON_COMPLETE fallback until then. Read-only production check
      of pool statuses before deploy.
- [x] The start-season route and button retire with the wait they ended
      (`POST /admin/donations/pool/start-season`, web admin donations page);
      openapi regenerated. Web part done 2026-11-18: button, dialog,
      `useStartDonationSeason`, `startAdminDonationSeason` and the four
      `startSeason*` / `startNewSeason` keys gone (`goal-pool-cards-failed`
      holds the page to its buttons). API part done 2026-11-18: route removed,
      `openapi.json` regenerated.
- [x] Copy: web `dashboard.adminDonationPool.noPoolDescription`, mobile
      `donations.noSeasonTitle` / `noSeasonBody` (renamed `noPoolTitle` /
      `noPoolBody`), and every other pool string that says "season", in en / fr
      / ar. Round = "Tour" (fr), "الدورة" (ar); reset copy says what it does
      (restart at T-shirts from zero, default prices, money stays pledged).
- [x] `.claude/rules/domain.md` "One round = one season" corrected: a pool round
      is not a big prize season.
- [x] Every write that needs a pool goes through the one opener: boot, order
      donation, points donation and `PATCH /admin/donations/pool`
      (`updateActivePool` → `getActivePool`) each create a season-1 pool today
      while none is ACTIVE (review 2026-11-18, edge case lens). Spec per caller:
      no ACTIVE pool → the next pool continues from the newest, never season 1.
- [x] A funded pool whose successor failed to save (claim to FUNDED, then the
      successor's opening threw) is repaired by the next write, not left with no
      shown pool. Spec: force the successor save to fail once → the next
      donation opens it, ledger total unchanged.
- [x] Clients read `status`: mobile `DonationImpactScreen` ("Active" pill,
      "current campaign"), `ImpactBanner`, `DonationImpactCard`,
      `OrderDetailsScreen` and web `merchant/community` show a completed pool as
      running today. After the loop only legacy data can be SEASON_COMPLETE;
      decide per screen (hide the pill, "goal reached") with the copy task.
- [x] Installed apps older than the null handling (`DonationImpactScreen` on
      master before 2026-11-14) keep their skeleton on `data: null`. Keep a pool
      always shown in production (the opener guarantees it) and note the minimum
      app version that reads null.

## Decisions

- **2026-11-18 - The pool never ends (owner).** "The donation pool is always
  active, it doesn't end; when we reach the goals it goes to the next one, until
  we finish the goals, then back to the first." No six-month donation calendar
  exists (owner: "do not implement a six-month donation calendar").
- **2026-11-18 - Donations keep flowing between big prize seasons (owner).**
  With the big prize's auto mode off and no season running, "the donation pool
  still works, the 5% still go there".
- **2026-11-18 - The write path opens the next pool, not a migration.** A
  first-pool migration was the alternative; it would still leave the write path
  needing a pool after every funded goal, so the write path owns it once, with
  the unique index settling races. Rejected: creating at boot (a side effect in
  a constructor, raced by every PM2 worker, and the source of the season-1
  pools).

- **2026-11-18 - Per-screen choice for a pool that is not `active`.** Mobile
  `DonationImpactScreen`: no goal is marked active (no pill, no highlighted row)
  and the cause reads "Goal reached" instead of "Current campaign".
  `OrderDetailsScreen`: the after-pickup thank-you drops its "Together: X" total
  (that pool does not hold this order's gift); the thank-you stays. Web
  `merchant/community`: the fund's progress label reads "Goal reached" instead
  of "Collection progress". Web admin: the badge already says "Round complete";
  a line says the next completed order opens the next round, and there is
  nothing to start. One predicate on mobile,
  `features/donations/utils/poolStatus.ts` (`isPoolRunning`).
- **2026-11-18 - `ImpactBanner` and `DonationImpactCard` unchanged.** They show
  the amount raised, the contributors and "hearts joined", all true of a
  completed round, with no pill or "current" wording. Rejected: a "goal reached"
  suffix on the Home banner, whose lines are capped at one in a fixed-height
  card (`heroCard.ts`), so it would be cut off in fr / ar.

- **2026-11-18 - One opener, in a transaction.** `getActivePool` and
  `creditActivePool` open the next pool through `openNextPool` (newest pool by
  `season`, `goalIndex`, `_id`; `positionAfter` it, or `roundStart(1)` on an
  empty collection), inside the caller's transaction where there is one. Boot,
  order donation, points donation and the admin's pool save all use it, so none
  writes a season-1 pool while older pools exist. E11000 on
  `uniq_single_active_pool` re-reads the winner.
- **2026-11-18 - Rotation is one transaction.** Claiming the funded pool
  (`status: ACTIVE` in the filter), opening its successor with the overflow, and
  any cascade commit together, so a failed successor save leaves the pool ACTIVE
  and the next write funds it again. Rejected: a repair pass on the next write
  (two code paths for one invariant).
- **2026-11-18 - The successor's target is the admin's snapshot price.**
  `targetOf` reads `itemPrice x targetCount` from the category snapshot, falling
  back to `DEFAULT_CATEGORY_PRICES`, so a price the admin set holds for every
  later round. A new round (`goalIndex 0`) resets the snapshot totals, not the
  prices.
- **2026-11-18 - Reset kept as the admin's restart, transactional.**
  `POST /admin/donations/pool/reset` archives every pool with `status: ARCHIVED`
  (the stopped goal used to stay ACTIVE + archived and was missing from the
  history), resets prices to the defaults and opens TSHIRTS of the next round,
  all in one transaction. Admin controls every rule
  (`feedback_admin_controls_everything`). The web hook marks the history stale.
- **2026-11-18 - Points donations through `DonationsService.donateFromPoints`.**
  The points debit (passed in as a callback), the pool credit and the
  `DONATION-POINTS-<id>` ledger row commit together; rotation runs after the
  commit. Loyalty no longer reaches into the pool model.
- **2026-11-18 - Correction to "One opener, in a transaction".** Nothing opens
  at boot: the openers are the order donation, the points donation and the
  admin's pool save (`PATCH /admin/donations/pool`); "boot" in that decision is
  wrong. Correction to "Rotation is one transaction": each cascade step
  committed on its own, unbounded. It is now one transaction for every goal the
  overflow fills, at most `MAX_GOALS_FUNDED_PER_ROTATION` (20); past the cap the
  last opened pool stays ACTIVE over its target and the next credit continues
  it.
- **2026-11-18 - Review fixes.** The admin's pool save matches `status: ACTIVE`
  (409 `CONFLICT` when the goal was funded since the read, no price moved) and
  rotates a target set at or below the amount. The restart sets ARCHIVED only on
  ACTIVE and FUNDED pools; DISTRIBUTED and SEASON_COMPLETE keep their status.
  `targetOf` falls back per field and refuses a target that is not a positive
  number. Every opening creates a missing category snapshot.

## Open questions

- **Blocking for deploy (owner):** "a stored SEASON_COMPLETE is continued by the
  next donation" holds only when no ACTIVE pool exists. Production may hold a
  SEASON_COMPLETE round next to a round-1 ACTIVE pool the old boot code created;
  then donations keep crediting round 1 and the waiting round is never
  continued. Owner runs, read-only:
  `db.donationpools.find({ isArchived: false }, { status: 1, season: 1, activeGoalCategory: 1, currentAmount: 1, targetAmount: 1 })`.
  A migration, if one is needed, is agreed with the owner first; no production
  data is changed before that.
- Non-blocking: two simultaneous resets each restart (the second archives the
  first's new pool), leaving an empty round in the history.
- Non-blocking: the admin moving `activeGoalCategory` by hand: a backward move
  keeps the snapshot totals; a forward move sets `completedGoals` to goals never
  funded; the target is not recomputed for the new goal.
- Non-blocking: mobile OrderDetails "together" shows the current ACTIVE pool's
  total even when this order's gift went to an earlier goal.
- Non-blocking: `DonatePointsDto.amount` accepts fractional points (1.04 points
  debits 1.04 and credits 0.010 TND).

- Non-blocking: the web admin "no pool" line (`noPoolDescription`, "No donation
  season has started yet") also shows when past pools exist but none is shown.
  Rewrite it with the copy task. Done 2026-11-18: "No donation yet. The fund
  opens with the next completed order." After this change a stored pool is
  always ACTIVE once the first donation ran (every opening and rotation is one
  transaction), so the line is only wrong on legacy data with no ACTIVE and no
  SEASON_COMPLETE pool; the read-only production check below says whether any
  exists.

- Non-blocking: `POST /admin/donations/pool/reset` archives every pool and
  starts a new round. Keep it as an admin "restart at T-shirts" (admin controls
  every rule) or retire it with start-season? Recommendation: keep, with its
  copy changed and a confirmation, since it is the admin's only override.
  Resolved 2026-11-18: kept (see Decisions).
- Non-blocking (owner, before deploy): read-only check of the stored pools,
  `db.donationpools.aggregate([{ $group: { _id: { status: "$status", archived: "$isArchived" }, n: { $sum: 1 } } }])`.
  Expected: at most one ACTIVE unarchived. A SEASON_COMPLETE one is continued by
  the next donation only when no ACTIVE pool exists (blocking question above).
- Non-blocking: the minimum installed app that reads `data: null` as "no
  donations yet" is the next AAB; older apps keep their skeleton on null. The
  opener keeps a pool shown once the first donation ran, so null is only seen on
  an empty collection.
- Non-blocking (found 2026-11-18, not this PR): the category snapshot adds the
  overflow to the next goal's snapshot as well as counting it in the funded goal
  (pre-existing double count); the admin donations page has hardcoded English
  strings and English-only history `CATEGORY_LABELS`; the merchant community
  bag-goal pill uses a raw hex and a hardcoded "Cycle #".
