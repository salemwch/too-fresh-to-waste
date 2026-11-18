---
status: ready-for-dev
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

- [ ] Funding MEDICINE opens TSHIRTS of the next round with the overflow
      (`rotateIfFunded` → `createNextPool`), instead of stopping at
      SEASON_COMPLETE and cutting the surplus. Spec: fund MEDICINE past its
      target → exactly one ACTIVE TSHIRTS pool, round + 1, `currentAmount` =
      overflow; pledged total in the ledger unchanged.
- [ ] No pool is created at boot (`initializeDefaultPool` in the constructor) or
      by a read. The donation write path opens the next pool when none is
      ACTIVE, continuing from the newest stored pool (TSHIRTS round 1 only on an
      empty collection). Spec: empty DB → first donation creates TSHIRTS round
      1; newest pool funded MEDICINE round 3 → TSHIRTS round 4.
- [ ] `createDonation`'s `$inc` matches `status: ACTIVE`. On a miss (the pool
      was funded between read and write) it re-reads the ACTIVE pool and applies
      there, in the same transaction. Spec: two concurrent donations that cross
      the target → no money lands on the FUNDED pool, the overflow is in the
      next one, ledger total = sum of donations.
- [ ] `LoyaltyService.donatePoints` stops reaching into
      `donationsService['donationPoolModel']`. A `DonationsService` method does
      the points debit, the pool credit, its ledger row (platform-funded) and
      the rotation in one transaction. Spec: a points donation that crosses the
      target rotates; a failed pool write leaves the points and the pool as they
      were.
- [ ] A stored pool still SEASON_COMPLETE (the old wait) is continued by the
      next write as a funded MEDICINE. `findShownPool` keeps its SEASON_COMPLETE
      fallback until then. Read-only production check of pool statuses before
      deploy.
- [ ] The start-season route and button retire with the wait they ended
      (`POST /admin/donations/pool/start-season`, web admin donations page);
      openapi regenerated.
- [ ] Copy: web `dashboard.adminDonationPool.noPoolDescription`, mobile
      `donations.noSeasonTitle` / `noSeasonBody`, and every other pool string
      that says "season", in en / fr / ar.
- [ ] `.claude/rules/domain.md` "One round = one season" corrected: a pool round
      is not a big prize season.
- [ ] Every write that needs a pool goes through the one opener: boot, order
      donation, points donation and `PATCH /admin/donations/pool`
      (`updateActivePool` → `getActivePool`) each create a season-1 pool today
      while none is ACTIVE (review 2026-11-18, edge case lens). Spec per caller:
      no ACTIVE pool → the next pool continues from the newest, never season 1.
- [ ] A funded pool whose successor failed to save (claim to FUNDED, then
      `createNextPool` threw) is repaired by the next write, not left with no
      shown pool. Spec: force the successor save to fail once → the next
      donation opens it, ledger total unchanged.
- [ ] Clients read `status`: mobile `DonationImpactScreen` ("Active" pill,
      "current campaign"), `ImpactBanner`, `DonationImpactCard`,
      `OrderDetailsScreen` and web `merchant/community` show a completed pool as
      running today. After the loop only legacy data can be SEASON_COMPLETE;
      decide per screen (hide the pill, "goal reached") with the copy task.
- [ ] Installed apps older than the null handling (`DonationImpactScreen` on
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

## Open questions

- Non-blocking: the web admin "no pool" line (`noPoolDescription`, "No donation
  season has started yet") also shows when past pools exist but none is shown.
  Rewrite it with the copy task.

- Non-blocking: `POST /admin/donations/pool/reset` archives every pool and
  starts a new round. Keep it as an admin "restart at T-shirts" (admin controls
  every rule) or retire it with start-season? Recommendation: keep, with its
  copy changed and a confirmation, since it is the admin's only override.
