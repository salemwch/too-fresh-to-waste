---
status: in-progress
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && the full real-MongoDB test:db
  run && pnpm build:deps && web type-check, test, lint, check:design && mobile
  type-check and test && knip && test:scripts && check:lockfile
---

## Intent

What `fix/review-durability-followups` (merged 2026-10-25, see
`review-followups-2026-10.md`) left open: the branch-wide adversarial review it
shipped without, the small noticed items, and the owner questions. One branch,
one PR, from a fresh session.

## Constraints

Same owner rules as the previous spec ("Owner rules for this work" there):
real-MongoDB tests red first, mutation check, no `--no-verify`, no em dash, no
deploys or production writes without asking, never reset / stash / checkout,
searches exclude `.env*`, at most two agents (`wfa-fixer`), one PR. CI minutes
are short: commits and the merge carry `[skip ci]` only after every gate in the
frontmatter passed locally.

## Tasks & Acceptance

- [x] Four lenses (`.claude/rules/adversarial-review.md`) on the merged diff
      `86039457..7353c784`, one agent per lens, findings collected before any
      fix: 29 edge cases, 4 deletions, 5 falsified claims of ~72, 7 verification
      gaps. Raw output: `review-followups-2-findings.md` (L1-n is the n-th Lens
      1 bullet; D, F, RG and MA ids are the lenses' own).

### Fix wave (one wave, grouped by module; red real-MongoDB test first)

- [ ] W-A Loyalty event durability: a failed in-process `order.completed` step
      is retried, not dropped (L1-1, F3); the login streak pays the points
      before or with the streak write, and a failed payment leaves the day
      unclaimed (L1-3, L1-4); a failed purchase-streak undo cannot strand an
      unpaid bonus (L1-5). Acceptance: each failure injected in a real-MongoDB
      spec leaves the account consistent and the retry pays exactly once.
- [ ] W-B RabbitMQ poison messages (L1-2, the RabbitMQ task below): bounded
      redelivery with a delay, then the dead-letter queue.
- [ ] W-C Seasons: freeze ranks only accounts whose user is ACTIVE (L1-7);
      freeze survives the transaction time limit at scale (L1-8, the 500k task
      below); a stuck tally is detected on its own timestamp, not `updatedAt`,
      and retries are capped (L1-9); `PUSH_UNAVAILABLE` at the close is retried
      inside the notice window (L1-10); the notice sweeps cannot be blocked by
      one batch of always-failing rows (L1-16).
- [ ] W-D Mobile leaderboard: the running season's percent wins over the claim
      status default (L1-11, RG-4); the grand-prize tier follows `hasGrandPrize`
      (L1-22); `NOT_LISTED` users get no discount tier (L1-23). Component tests
      render `LeaderboardScreen` and `PrizeInfoModal`.
- [ ] W-E Reviews: the post-commit `review.created` emit cannot turn a saved
      review into 500 (L1-12); string `orderId` and `isDeleted: null` reviews
      are covered by the duplicate check, a new migration and the index (L1-13,
      L1-14; production counts first, read-only); restore after cascade delete
      skips the order that already has a live review and still refreshes shops
      (L1-15); remove the orphan JSDoc (D4).
- [ ] W-F Offers: a SUSPENDED offer past its window goes back on sale only by
      reactivation (L1-17); a `totalQuantity` change on an over offer goes
      through the status machine (L1-18, F4); toggle judges the status (L1-19);
      a bulk action that fails part way audits what it applied and says so
      (L1-20); the urgent list filters `isActive` (F1);
      reserve/cancel-reservation sync sold-out status (F2); admin restore branch
      and its `OFFER_CHANGED` guard tested (RG-1); web bulk refusals use the
      generated `BulkOfferActionResultDto` (MA-1).
- [ ] W-G Notifications: a malformed `target.userId` answers `INVALID_TARGET`
      again (L1-21).
- [ ] W-H Web: an error toast is dismissed by the next success (L1-24, 3 sites);
      admin winners page test for the discount percent (RG-3); client voting /
      admin types from generated types where they exist (MA-1).
- [ ] W-I Verification: a boot test that compiles `AppModule`'s DI graph (RG-2);
      the cancel path throws `ORDER_NOT_CANCELLABLE` (MA-2); a backend spec ties
      `MOBILE_DEEP_LINK` and the Konnect fallback to `MOBILE_APP_SCHEME`, and
      `registration-chains.md` names it (D1).
- [ ] W-J Scripts and docs: credential masking with fixed strings, not regex,
      with a script test (L1-25, RG-5); `mutate-changed.sh` handles renames and
      a missing merge base (L1-26); README check case rule decided (L1-27);
      pointers to `dependency-history.md` (D2); rule path scoping gaps (D3); the
      `plan.sh` claim corrected (F5).
- [ ] A locked season field sent with its current value is refused (the admin
      form never sends it): keep, or accept the same value as `discountPercent`
      does. Owner call.
- [ ] `OFFER_NOT_FOUND` when a reviewed order's offer was hard-deleted (the
      archive purges offers after 30 days): decide what a review of such an
      order answers.
- [ ] The push service ignores notification preferences outside the winner push:
      trace each push path, gate on the preference, red test first.
- [ ] Season freeze at about 500k accounts: a scale check (time and memory of
      `closeSeason` at that size), read-only.
- [ ] Production index drift (read-only `db:migrate:status` against production,
      owner runs it): the local database has `reviews.orderId_1` unique (schema:
      sparse), `users.phoneNumber_1` unique sparse (schema: sparse) and
      `users.email_1` unique (schema: unique partial `deletedAt: null`). If
      production has the same, each needs a migration.
- [ ] Noticed by the agents, check then fix or record:
  - Jest 29 `restoreAllMocks` wipes `jest.fn()` implementations: the offers
    integration specs other than `offer-update-lifecycle` carry the trap.
  - A title or description edit does not purge the discovery lists (old copy on
    cards up to the 2-minute TTL).
  - `Types.ObjectId.isValid` accepts any 12-character string; services rely on
    the route pipes.
  - `voting-prize.service.spec.ts` checks `liveWinners`' sort only as a mock
    call.
  - Unused files: `common/middleware/query-performance.middleware.ts`,
    `security.middleware.ts`, `sanitization.middleware.ts` (no importer).
  - Two MFA services (`users/` and `auth/`); voting's `VOTING_ERROR_CODES`
    thrown as bare strings; stale path in `merchant-earnings.md`; a TODO in
    `csp-report.controller.ts` (claims from the docs agent, unchecked).
- [ ] RabbitMQ: `Nack(true)` requeues at once, so a message that always fails
      spins for its 24-hour TTL before dead-lettering (every listener does
      this). Decide a retry delay or a redelivery count.
- [x] zod 4 for web and `packages/shared`, GHSA-mrhx-c7xc-m3w5 dropped from
      `ignoreGhsas` (c9230ca6 and the commit after it, on master; see
      Decisions).
- [ ] Hermes device smoke test of sign-in and registration on zod 4, before the
      next mobile release upload.
- [ ] Later release: remove the `rating_<n>` fallback in `reviews-page.tsx`
      `starCount` and its test, once the whole-star API is live.

## Decisions

- 2026-10-25: zod 4 landed on master directly, ahead of this branch, because the
  Dependabot zod 4 previews failed the Vercel install (`packages/shared` used
  APIs zod 4 removed). Owner asked for the fix pushed to master without a CI
  run, gated locally. It replaces Dependabot #157 / #158 / #160. Record:
  `docs/decisions/dependency-history.md` (2026-10-25, zod 4.6.7).
- 2026-10-25: four lenses ran on 86039457..7353c784 before any fix (owner rule
  "review once, fix in one wave"). Findings are grouped into one wave by module
  (W-A to W-J) rather than by lens, so each module is changed once.

## Open questions

Owner calls, carried from the previous spec, none blocking the tasks above:

- Keep the backfill points paid to suspended / blocked accounts? (Recommended:
  keep.)
- Stored shop reviews written without an order (`isVerifiedPurchase: false`):
  keep, hide, or migrate?
- Production read-only counts to decide old seasons:
  `db.votingcycles.countDocuments({status:{$in:["COMPLETED","EXPIRED","ARCHIVED"]}})`
  and `db.prizeclaims.countDocuments({})`.
- The "10%" copy in the apps now that the percent is per season.
- Should a season be allowed to overlap the previous one or start back-dated
  (`CreateCycleDto`)? (streak spec L1-6 / L3-7)
- Should the login-streak day count restart each season? (streak spec L1-7)
- Blocking W-C (L1-6): an account suspended, blocked or deleted after a season's
  standings froze can still claim that season's discount or grand prize. Refuse
  the claim, or honour the frozen result? (Recommended: refuse while the account
  is not ACTIVE; a restored account can claim inside the claim window.)
- Blocking W-B: RabbitMQ retry policy. Recommended: a per-queue retry queue
  (message TTL, dead-lettering back to the work queue) with delays 10s / 1m /
  10m, counted from `x-death`, then the existing dead-letter queue after the
  third failure; no in-process sleep.
