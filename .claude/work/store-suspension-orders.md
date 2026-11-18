---
status: ready-for-dev
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local src/orders
  src/offers src/admin && pnpm --filter @foodwaste/web type-check check:design
  && pnpm --filter @foodwaste/mobile type-check test
---

## Intent

A store that stops trading stops taking orders at once, and its open orders end
with a reason anyone can read later. Two triggers: an admin suspension, and the
end of a trial (or of a paid period). Customers are refunded and told, in their
language.

## Constraints

- Verified 2026-11-18 by reading (not yet reproduced; red test first):
  - `TrialExpiryTask` runs at 00:10 UTC (01:10 Tunis) and sets
    `subscriptionStatus: 'suspended', isActive: false`. It touches no offer and
    no order. The only listener of `establishment.trial.expired` sends the
    merchant a notice.
  - Offers are deactivated only on `admin.establishment.suspended`
    (`offers/listeners/admin-establishment-events.listener.ts`).
  - Neither the public offer queries nor order creation read the store's
    `isActive` or `subscriptionStatus` (grep of `src/offers`, `src/orders`).
  - `trialEndsAt` is approval time + `TRIAL_DURATION_MS`, so a trial ends at an
    arbitrary time of day.
  - `order.cancellationReason` is free text; no code says why.
  - `ACCOUNT_CLOSURE_CANCELLABLE` lacks RESERVED (a cash pickup order starts
    RESERVED, `order.service.ts`).
- OUT_FOR_DELIVERY is never cancelled by this path: the driver holds the food
  and the cash; only the failed-delivery workflow ends it.
- DRIVER_ASSIGNED is cancelled with the driver unassigned (audit entry kept).
- Refunds reuse the closure path (`cancelForAccountClosure`: claim per order in
  a transaction, refund, stock release). Idempotent on rerun.
- Customer push and email in en / fr / ar; no technical text reaches a user.

## Tasks & Acceptance

- [ ] A machine-readable cancellation code next to the text (`cancellationCode`,
      e.g. `TRIAL_EXPIRED`, `SUBSCRIPTION_EXPIRED`, `STORE_SUSPENDED`), shared
      list in `packages/shared`, shown in admin and merchant order views.
      Optional field, no backfill.
- [ ] Trial end at the Tunis midnight after the last trial day; the scan runs at
      00:00 Africa/Tunis. Spec: trial ends 2026-12-01 00:00 Tunis → the store's
      offers are expired and its open orders cancelled with `TRIAL_EXPIRED`.
- [ ] Order creation refuses an offer of a store that is not trading
      (admin-suspended, or trial / subscription ended by the clock even before
      the scan runs). Spec: `trialEndsAt` passed one second ago, scan not run →
      order refused with a translated error.
- [ ] Public offer lists and offer detail hide a store that is not trading.
- [ ] Offer create and publish refused for an admin-suspended store (today only
      `subscriptionStatus === 'suspended'` is checked; backend rule 13: every
      path).
- [ ] Admin suspension carries a kind (administrative / subscription / safety)
      and a choice for open orders (cancel by default; safety always cancels).
- [ ] RESERVED (and DRIVER_ASSIGNED with unassign) cancelled by the store path.
      Decide separately whether account closure should add RESERVED too (same
      constant today).
- [ ] Customer notice per cancelled order, en / fr / ar; admin audit lists the
      affected orders.

## Decisions

- **2026-11-18 - A trial that ends cancels open orders (owner).** "When a trial
  expires we should cancel the orders and put them cancelled as expired trial so
  we know the reason... his offer immediately at 00:00 should be expired."
- **2026-11-18 - The clock refuses, the scan cleans up.** Order creation checks
  the trial and subscription end itself, so the cut is exact at 00:00 even if
  the scan runs late or a replica misses it; the scan then expires the offers
  and cancels what was already open. Rejected: relying on the scan alone (a late
  or failed run leaves the store taking orders).
- **2026-11-18 - A code, not only text.** `cancellationReason` stays the human
  text; reporting and the UI read the code. Rejected: matching on the free text
  ("Order expired automatically", "[Admin] ...").
