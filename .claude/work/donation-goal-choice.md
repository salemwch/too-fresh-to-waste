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

Paused 2026-12-12 at the owner's request (token use). Branch
`feat/donation-goal-choice`, 24 commits ahead of master, working tree clean, not
pushed, no PR. Nothing below is half-written: the two stopped agents had changed
no file.

### Done

- [x] B1 (de3b08a2, 2a8c4743) backend: model, credit loop, completion, choice,
      sweep, refund, deletion, points, stats, admin, other readers, migration
      `20261211-01`; real-MongoDB specs red first
- [x] S shared types and `openapi.json` regenerated
- [x] B2 (6477c3ff) stats cached 60 s with invalidation, index-backed totals,
      contributors removed on refund, migration `20261212-01` (contributor rows
      from gifts), admin prices in fund ledger / store fund / merchant wins, one
      season map, k6 concurrent choices, `GOAL_SEQUENCE` and
      `DONATION_CHOICE_ERROR_CODES` in packages/shared
- [x] M1 (29a39856) mobile Profile badge, impact card notice, GoalChoice on
      DonationImpact and in the post-pickup sheet
- [x] M2 (abd49774) mobile five equal goals, Home banner / card / after-pickup
      on all-time totals, shared stats key, vote-live tab label, donation money
      via `formatOfferPrice`
- [x] W1 (ccbd07b2) web Humanity Mission page: founder letter ar/fr/en signed
      Founder, five live goals (ISR 5 min) with ink drawings (DESIGN.md §13.16,
      §19-E57), thank-you card, partners copy, hero image / pledge / pillars /
      `#ff7973` removed, DonateAction schema copy corrected
- [x] A, H (12155946) web audit fixes and raw hex to tokens
- [x] G (89c29f04) admin offers featured star contrast and label

### Not done yet (resume here, in this order)

- [ ] W2 web (apps/web only):
  - admin donations page per goal: edit item price and count for the five goals
    (`PATCH /admin/donations/pool` `categoryPricing`), history by goal; remove
    every call to the removed `POST /admin/donations/pool/reset` and the removed
    PATCH fields (grep `pool/reset`, `activeGoalCategory`, `targetAmount`,
    `restart`). **The web build calls removed routes until this is done: do not
    merge before it.**
  - merchant community / wins / store fund per goal, waiting gifts shown as
    waiting (`waitingTnd`)
  - merchant loyalty page (`loyalty-page.tsx`, the only `POST /loyalty/donate`
    caller): the giver picks the goal
  - web uses `GOAL_SEQUENCE` (goals-model.ts, admin list) and the shared enum in
    `types/dashboard.ts`; `DONATION_CHOICE_ERROR_CODES` mapped
  - T tier colours: DESIGN.md §20 tier tokens, web `types/loyalty.ts` to the
    owner's set (above), parity test against mobile `tiers.ts`
- [ ] B3 backend + mobile leftovers:
  - merchant-wins `season` 5-min cache invalidated on fund changes
  - refund contributor removal also sees points gifts in that pool
  - committed k6 fixtures carry `donationGoal` (rerun the seed)
  - `verify:indexes:strict` on the local DB incl. `contributors_by_user`
  - mobile `choiceError.ts` uses `DONATION_CHOICE_ERROR_CODES`;
    `goalCategories.ts` built from `GOAL_SEQUENCE`
- [ ] Review lenses once over the whole branch (adversarial-review.md)
- [ ] Gates: backend `check:all`, `test:db:local` (DB code changed),
      `pnpm     type-check`, web `check:design` + `check:bundle`, mobile
      `test` + `check:release-bundle`, `check:lockfile`
- [ ] One PR; at deploy the release step runs migrations `20261211-01`,
      `20261212-01` and builds 5 indexes (production DB change: owner's go)

### Known after deploy

- Recheck the live 404 h1 (not reproduced in code).
- Deploy window: the old version may credit any of the five ACTIVE pools.

## Decisions

- 2026-12-11: spec opened from the owner's request; current state mapped by two
  read-only searches, key claims re-checked in code.
- 2026-12-11: owner answers 1-6 above. "First goal not full" is read as "first
  goal in the lowest round", so chosen gifts may run a goal ahead without making
  AUTO skip the others forever.
