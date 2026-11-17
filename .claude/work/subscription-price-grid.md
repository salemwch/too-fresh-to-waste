---
status: done
scope: cross-app
gate:
  pnpm build:deps && pnpm --filter @foodwaste/backend check:all && pnpm --filter
  @foodwaste/web type-check && pnpm --filter @foodwaste/web check:design
---

## Intent

Merchants are charged the owner's price grid of 2026-11-05 (Standard 19.900, Pro
29.900 TND HT a month; 238 and 358 TND HT a year; TVA 19% added at checkout)
instead of the 15.500 / 30.500 TND the app charges today, and the merchant
dashboard shows the same prices the server charges. Split out of
`.claude/work/organization-billing.md` (its first task) so the new prices are
live before the first 60-day trials end in February 2027.

## Constraints

- One price table, in `packages/shared`, read by the backend charge, the webhook
  check and the web plan dialog. No hand-typed copy anywhere.
- Millimes everywhere; TTC = HT x 1.19, rounded once, per line.
- The webhook checks the captured amount against the amount the payment was
  started with (stored at initiate), not against the table at webhook time: a
  payment started before a price change must still be honoured.
- A month is 30 days and a year 365 (the expiry already uses them); the per-day
  price divides by the same lengths.
- Merchant pricing copy: never "free" (`merchant_pricing_copy_rule`).
- Out of scope (stay in organization-billing.md): organization yearly billing
  per point, 1 January charges, ClicToPay, the Business / Enterprise pricing
  page, invoices.

## Tasks & Acceptance

- [x] Shared `subscription-pricing.ts`: HT table, VAT 19%, cycle days,
      `subscriptionPrice(tier, cycle)` giving HT, VAT, TTC and per-day HT in
      millimes; 100% covered.
- [x] Backend charges `ttcMillimes` (23 681 / 35 581 monthly, 283 220 / 426 020
      yearly), stores `pendingAmountMillimes` at initiate, the webhook grants
      only when the captured amount equals it (table price when a legacy pending
      payment has none), and unsets it on activation.
- [x] `subscription-period.ts` reads the cycle lengths from the shared table.
- [x] Web plan dialog: per-day HT price large, the billed HT price and the TTC
      paid under it, from the shared table, in en / fr / ar.
- [x] Tests: shared table pinned to the owner's figures; webhook unit spec on
      the shared table plus stored-amount cases; HTTP + real MongoDB spec for
      initiate then webhook; web dialog test in three locales.
- [x] README of the subscription module updated; gate green.

## Decisions

- 2026-11-17 (owner): yearly prices are 238 and 358 TND HT (what the owner wrote
  on 2026-11-05), not 12 x the monthly price (238.800 / 358.800).
- 2026-11-17 (owner): the plan dialog shows the price per day, as decided on
  2026-11-05 for Business prices: per-day HT large, billed price under it.
- 2026-11-17: the table lives in `packages/shared` (like `deliveryFee.ts`) and
  not behind an API route: both apps need it at build time and a route would
  still change `openapi.json` in `packages/shared`. Cost accepted: a change to
  `packages/` runs the full CI.
- 2026-11-17: no migration. `pendingAmountMillimes` is optional; a pending
  payment started before this release has none and is checked against the table,
  so an old 15.500 payment completing after the deploy is not granted and stays
  pending for reconciliation (owner 2026-11-05: no paying users yet).

- 2026-11-17: the dialog's own price keys `tnd`, `perMonth` and `perYear` are
  removed (nothing else reads them); the money formatter writes the currency.
  The per-day figure keeps the old `text-3xl font-bold` stat size, now with
  `tabular-nums` (DESIGN.md §3.5). Spacing baseline regenerated for the new
  price block (4 px gaps, existing token).
- 2026-11-17: each new test was run against master's code first: the HTTP spec
  fails 13 of 14 (the one that passes, a payment started at 15.500 and paid
  15.500, grants on master too), the dialog test 15 of 17 (the two that pass
  check the Subscribe call, unchanged).
- 2026-11-17: gate green (backend `check:all` 318 suites / 6,585 tests, the two
  real-MongoDB specs, shared with coverage, web type-check / design / i18n
  suites, mobile type-check, turbo lint + build, knip, `test:scripts`).
  `mutate:changed` on the two backend files: 0 survivors; the one uncovered line
  (the initiate `$set`) is held by the real-MongoDB spec. The mobile release
  bundle cannot run from a worktree (Metro blocks `.worktrees/`); CI runs it.
- 2026-11-17: the first push failed in pre-push and damaged the local repo. From
  a worktree, git exports GIT_DIR to the hook, and `test:scripts` (in pre-push
  since #188) ran its throwaway repos' git through it: shared config
  `core.bare=true` and `user.name=ci`, two junk branches, a junk commit on this
  branch. Nothing was pushed. Restored by hand (core.bare false, the test
  identity removed so the global salemwch applies, junk refs deleted, branch
  reset to `a96a7316`). Fixed in this PR rather than pushing with `--no-verify`:
  `scripts/__tests__/git-isolation.mjs` drops git's repository-local variables
  (`git rev-parse --local-env-vars`) first in every script test that starts a
  process, and a test fails when one does not import it. Proven with GIT_DIR on
  a decoy repo: 126 / 126, decoy and real repo untouched.

## Open questions

- Non-blocking: the Arabic copy of the dialog needs the owner's read.
