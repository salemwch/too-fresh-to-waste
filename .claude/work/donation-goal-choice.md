---
status: in-progress
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all; pnpm type-check; web check:design;
  mobile test
---

## Intent

Every order's donation (`subtotal * 0.19 * 0.05`) goes to a goal the customer
chooses, instead of one pool that fills the goals one after another. All five
goals (TSHIRTS, PANTS, SHOES, CHILDREN_STUDIES, MEDICINE) are open at once, each
with its own balance, and the web Humanity Mission page shows each one. Owner
request 2026-12-11; the page redesign (letter, five goal bars, thank-you card,
Heroes block) ships in the same release, because "you choose in the app" is only
true once the app has the choice.

## Owner decisions (2026-12-11)

- After the order is completed (post-pickup sheet and review), the Profile tab
  in the bottom bar shows a small red number; the third impact card on Profile
  (`DonationImpactCard`) shows a notice; tapping it opens the choice of goal for
  that order's amount.
- The choice is final: no changing it afterwards.
- No choice within 24 h: it goes to the first goal in sequence order that is not
  full; if that one fills, the rest goes to the next, and so on.
- No video on the page. The thank-you text (Arabic, owner's words) replaces "A
  10 DT bag adds 95 millimes". The founder letter is written (Arabic).
- Concept page: `%TEMP%\humanity-mission-concepts\chosen.html` (outside repo).

## Current state (mapped 2026-12-11, file:line in backend `src/`)

- Write: `order.completed` (pickup `order.service.ts:1708`, delivery
  `drivers.service.ts:463`) -> `order-events.listener.ts:96` -> `createDonation`
  (`donations.service.ts:341`): one transaction credits the single ACTIVE pool
  (`creditActivePool` :304), the category snapshot, the UserDonation
  (`donationPoolId`, `goalCategoryAtContribution`) and the pledge (`bookPledge`
  :431); then `rotateIfFunded` (:603) and the `post-donation` queue job
  (contributor count, badges).
- Second credit path: `donateFromPoints` (:567, `POST /loyalty/donate`) credits
  the ACTIVE pool with no UserDonation, no contributor, no job.
- Single-pool assumptions: unique partial index `uniq_single_active_pool`
  (`donation-pool.schema.ts:153`), `ACTIVE_POOL`, `openNextPool`, the goal
  sequence helpers, admin `updateActivePool` (:816) / `restartRound` (:902),
  `merchant-wins.service.ts:177` (`season()`), `fund-ledger.service.ts:131`
  (groups by `goalCategoryAtContribution`), `public-merchant.service.ts:293`,
  `scripts/verify-loadtest-invariants.ts:223`.
- Reversal: `order.refunded` -> `reverseForOrder` (:478) reduces the stored pool
  only while it is ACTIVE, else ABSORBED_BY_PLATFORM.
- Readers: `GET /donations/stats` (`activeGoalCategory`, `goalIndex`,
  `completedGoals`, `season`, `categoryProgress`), `GET /donations/user/stats`
  (no client calls it), admin pool / reset / history routes.
- Mobile: `AfterPickupSheet` (opens only while `OrderDetailsScreen` is open),
  `FloatingTabBar` custom bar (no `tabBarBadge`; `VotingLiveDot` precedent),
  `DonationImpactCard` (Profile), `DonationImpactScreen` (one "Active" pill),
  `ImpactBanner` (Home). No pending-action concept, no donation push or deep
  link.
- Web: admin donations page picks `activeGoalCategory`; merchant community page,
  merchant wins, store page fund; humanity-mission page is static.

## Bug found while mapping (fix inside this work)

Production `contributorCount` is 0 with 1.16 TND in the pool. Code paths that
cause it: points donations never count a contributor; the job increments the
credited pool, which an overflow may have just closed; a failed enqueue after
commit is reported as DONATION_FAILED and every replay returns early without
re-enqueueing (`donations.service.ts:350`); the dedupe script does not merge the
count. Which one hit production is not verified (needs the production rows).
Counting inside the allocation transaction removes the first three.

## Owner answers (2026-12-11, second message)

1. The choice is also offered in the post-pickup sheet; the badge and Profile
   card are the fallback.
2. One choice covers every gift the customer has waiting.
3. A chosen goal that fills: the rest goes to that same goal's next round.
4. Points gifts: the goal is chosen on the same screen.
5. No push for now (the sheet, the badge and the card are the channels). A
   decision, not an open task.
6. "5%" is 5% of our 19% commission ("profit"), never 5% of the order price. The
   letter's "5% of every project" sentence is not used.

Also asked: fix every bug found while mapping (contributor count), audit the web
app and fix what is found, and leave nothing open.

## Design (final)

**Goals and rounds.** One DonationPool per goal per round. Exactly one ACTIVE
pool per goal (five in all): the unique partial index `uniq_single_active_pool`
becomes `uniq_active_pool_per_goal` on `activeGoalCategory` where ACTIVE and not
archived. `season` is that goal's round. A pool that reaches its target becomes
FUNDED (`currentAmount` = target) and the same transaction opens that goal's
next round with the rest. A goal with no ACTIVE pool (unreachable after the
migration) is opened by the write that needs it, E11000 being the losing
writer's normal path.

**Where a gift goes.**

- CHOSEN: the customer's goal; what overflows goes to that goal's next round.
- AUTO (24 h passed, or an old app's points gift): the first goal in
  `GOAL_SEQUENCE` order among those in the lowest round. A goal that finished
  its round waits until the others finish theirs (owner rule "if the first is
  complete it goes to the next"); overflow re-applies the rule.
- One credit loop serves both, at most `MAX_GOALS_FUNDED_PER_ROTATION` funded
  pools per credit, inside one transaction with the contributor count.

**UserDonation.** `allocation`: PENDING | CHOSEN | AUTO (absent = allocated
before this change); `choiceDeadline` (completion + 24 h); `allocatedAt`;
`allocations[]` {poolId, category, amount} for exact reversal; `donationPoolId`
and `goalCategoryAtContribution` set at allocation (first pool credited).
Indexes for the sweep (PENDING by deadline) and the customer's pending list.

**Completion.** `createDonation`: the UserDonation (PENDING) and the pledge in
one transaction; no pool is credited. The badge job is queued after; a failed
enqueue is logged and never turns a recorded gift into DONATION_FAILED.

**Choice.** `GET /donations/me/pending` -> {count, amount, currency,
earliestDeadline, autoGoalCategory}. `POST /donations/me/choice` {category} ->
allocates every PENDING gift of the caller (compare-and-set on PENDING, so it is
final and safe against the sweep); none pending -> 409 with an error code in the
catalogs.

**Sweep.** Every 5 minutes (cron slot + lock): PENDING past `choiceDeadline` ->
AUTO, in batches. The deadline lives in MongoDB, so a restart loses nothing.

**Contributors.** Counted in the allocation transaction: an upsert on
PoolContributor {poolId, userId}; a new row increments that pool's
`contributorCount`. Points gifts count too. Fixes the production 0.

**Refund.** PENDING: marked reversed, no pool touched. Allocated: each
allocation reduces its pool while ACTIVE and holding enough, otherwise absorbed
by the platform; legacy gifts use `donationPoolId`.

**Account deletion.** Pending gifts are allocated AUTO before the user's gifts
are soft-deleted.

**Stats.** `GET /donations/stats` adds `goals[]` (sequence order: category,
round, currentAmount, targetAmount, itemPrice, targetCount, itemsFunded,
percent, contributorCount, roundsCompleted), `pendingAmount`,
`autoGoalCategory`, all-time totals. The legacy fields stay, read from the AUTO
goal's pool, for app versions already installed.

**Admin.** Per-goal price and count (a lower target that the balance already
reaches funds the pool). Moving "the active goal" and restarting a round are
removed: neither means anything with five open goals.

**Other readers.** merchant wins, fund ledger, the public store fund, the
load-test invariant (one ACTIVE pool per goal), the dedupe script (per goal, and
it merges `contributorCount`).

**Mobile.** A red number on the Profile tab (waiting gifts); a notice on
`DonationImpactCard`; the choice inline at the top of DonationImpact, in the
post-pickup sheet and on the points-donation screen (one shared component: five
goals, the deadline, a confirm button naming the amount and the goal, "this
cannot be changed"); DonationImpact shows five equal goals.

**Web.** Humanity Mission page as approved (letter, five live goals, thank-you
card, corrected partners, Heroes block); admin donations per goal; merchant
community, wins and store fund per goal.

**Migration (release step).** Open the missing ACTIVE pools (round 1); existing
UserDonations stay as they are (allocated).

## Tasks & Acceptance

- [x] B1 (de3b08a2, 2a8c4743) backend: model, credit loop, completion, choice,
      sweep, refund, deletion, points, stats, admin, other readers, migration;
      real-MongoDB specs red first; `check:all`
- [x] S shared types and `openapi.json` regenerated
- [x] M1 (29a39856) mobile badge, card notice, GoalChoice on DonationImpact and
      in the post-pickup sheet. No mobile points-donation screen exists: the
      only `POST /loyalty/donate` caller is the web merchant loyalty page, so
      the goal picker there is W.
- [ ] M2 mobile: DonationImpact five equal goals and ImpactBanner from
      `goals[]`; HomeScreen invalidates a shared key, not the literal;
      VotingLiveDot's label is read inside the tab label; knip on
      `fakeDonationsApi` `NONE_PENDING`; `DONATION_NOTHING_PENDING` in the
      packages/shared client list (registration chain)
- [ ] M mobile (umbrella): badge, card notice, choice component in three places,
      DonationImpact five goals; en/fr/ar; `test`, `type-check`
- [ ] B2 backend follow-ups: admin prices in toFundedItems, contributors
      decremented on refund, stats index-backed and cached, one season map, k6
      scenario 5, DONATION_NOTHING_PENDING in the shared client list
- [ ] W1 web humanity page (live goals, letter, thank-you card, partners)
- [ ] W2 web admin donations per goal (no reset, no active-goal move), merchant
      community / wins / store fund per goal, the merchant loyalty points
      donation picks a goal, web tier colours to the owner's set as tokens
- [ ] W web (umbrella): humanity page, admin, merchant pages; en/fr/ar; gates
- [x] A (12155946) web audit (2026-12-11; gates were green, 7681 tests): fix the
      fr/ar 404 blog link on how-to-collect, the French title on en/ar
      parcless-bag, the missing titles on login and merchant-signup, the 404
      page without h1 or title, the missing (marketing) error.tsx, the raw hex
      on ParclessBagClient (humanity page hex goes with its rewrite). Done
      2026-12-11 (uncommitted), plus the fr parcless description cut to 145
      characters.
- [x] H (12155946: 88 -> 19 allowlisted values in code, ratchet
      `raw-hex.ratchet.test.ts`) raw hex in web: 88 left in 22 files
      (DESIGN.md's "221" is stale). Allowed: `globals.css` token definitions and
      the documented `BRAND_PRIMARY_HEX` places (global-error, not-found,
      silent-refresh, chunk-error-boundary, brand-colors). Move the rest to
      tokens (Footer, parcless-bag.css, merchant-signup.css, loyalty.ts,
      sections, dashboard pages, driver-fleet-map via `tokenColor`), add a
      ratchet test so none come back, update DESIGN.md §19-E11 and the audit
      count.
- [ ] T (owner 2026-12-11: the app's set for both - bronze #B87333->#CD7F32,
      silver #C0C0C0->#E8E8E8, gold #FFD700->#DAA520, platinum #1A1A2E->#16213E
      with white text) loyalty tier colours: web `types/loyalty.ts` and mobile
      `loyalty/constants/tiers.ts` disagree (platinum light grey on web, dark
      navy on mobile) and neither is a token: owner picks one palette, then a
      DESIGN.md §20 addition shared by both apps
- [x] G (done 2026-12-11: gold fill, primary outline, labelled) admin offers
      featured star (`text-gold` on white) is under 3:1 for a non-text mark
      (WCAG 1.4.11)
- [ ] Remove the humanity-mission `#ff7973` allowlist entry with the page
      rewrite
- [ ] Review lenses once; full gates; PR

## Decisions

- 2026-12-11: spec opened from the owner's request; current state mapped by two
  read-only searches, key claims re-checked in code.
- 2026-12-11: owner answers 1-6 above. "First goal not full" is read as "first
  goal in the lowest round", so chosen gifts may run a goal ahead without making
  AUTO skip the others forever.
