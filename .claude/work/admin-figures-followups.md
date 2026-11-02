---
status: draft
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all; pnpm --filter @foodwaste/web
  type-check
---

## Intent

Proposal, not approved. Admin figures that are wrong or misleading, found on
2026-11-02 while fixing the dashboard's "Needs your attention" cards and making
every admin stat card one component (branch `fix/admin-stat-cards`). Each was
checked against production's own answers (read-only, admin session) or the code;
none is fixed on that branch.

## Constraints

- The owner approves each item before work starts; backend items need a manual
  Render deploy (GitHub Actions is billing-blocked).
- A figure that cannot be known shows `MISSING_COUNT`, never 0.

## Decisions

- 2026-11-02: fixed on `fix/admin-stat-cards`, not here: open reports read
  `pending`, the disputes tile counts cancelled orders (what its tab lists), the
  dispute alert reads `disputeRate` as a fraction (`DISPUTE_RATE_ALERT`),
  approvals and "Active merchants" count from the establishment search total,
  the impact banner is titled with the selected period ("since launch" was
  wrong), goal and pool cards show `MISSING_COUNT` on a failed request.

## Open questions

1. Non-blocking, product: dashboard and analytics periods are calendar periods
   ("This month" on 2026-11-02 is 1-2 November, so the analytics page showed 0
   orders and 0 kg while the week had 4 orders). Rolling windows (last 7 / 30
   days) would not empty at the start of every month. Owner's call.
2. Non-blocking, backend: `revenue.revenueGrowthRate` is `9007199254740991`
   (Number.MAX_SAFE_INTEGER) for month, quarter, year and all: a division by a
   zero previous period. Should be `null`.
3. Non-blocking, backend: the top performer's `totalRevenue`
   (`establishments.topPerformingEstablishments`) is 54 for the only merchant
   while `revenue.totalRevenue` is 39 for all time. One of the two counts orders
   the other does not.
4. Non-blocking, backend: `users.activeUsers` is larger than `users.totalUsers`
   for a period (month: 7 vs 4, week: 23 vs 20): `totalUsers` counts users
   created in the period, `activeUsers` users seen in it, under labels that read
   as the same population.
5. Non-blocking, backend: for a moderator, the moderation stats route
   (`ReportService.getDashboardStats`) counts only reports assigned to them, and
   assigning a report moves it to In Review, so their "Pending" and the
   dashboard's "Open reports" read about 0 while unassigned reports wait.
6. Non-blocking, web: after a successful load, a failed refetch keeps the old
   figure on every card with nothing marking it stale (TanStack keeps `data`).
7. Non-blocking, web: the Merchant Wallets tab says "No merchant wallets" with
   one merchant live. Correct, since only online (Konnect) sales credit a wallet
   and online payment is off, but the empty state could say that cash sales are
   tracked on the Commission page.
8. Non-blocking, web: the offers page's "Price violations" and "Low pickup"
   cards have no data source and always show `MISSING_COUNT`.
