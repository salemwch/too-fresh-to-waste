---
status: ready-for-dev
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

- [ ] Four lenses (`.claude/rules/adversarial-review.md`) on the merged diff
      `86039457..<merge commit>`, one agent per lens, findings collected before
      any fix. They ran on the streak work only; the rest of the branch
      (reviews, seasons and prizes, offers, notices, notifications) shipped on
      the local gates alone.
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
