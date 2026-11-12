---
status: done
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
- 2026-11-02: the owner asked for open questions 1-6 and 8 to be fixed on the
  same branch. Done there:
  - 1: week / month / quarter / year are the last 7 / 30 / 90 / 365 days (DAY
    stays today in Tunis); the previous period is the same length just before.
    Rejected: keeping calendar periods and adding rolling ones beside them (two
    selectors meaning nearly the same thing). The fixed "this month / this year"
    fields keep their calendar meaning, as their names say.
  - 2: `revenueGrowthRate` is `null` when the period before earned nothing, for
    all time, or on a failed query; DAY now has a rate (the minimum length of
    one day had made it always 0).
  - 3: top performers count the period's orders and only REVENUE_STATUSES for
    revenue, so the ranking adds up to `revenue.totalRevenue`.
  - 4: no figure changed; the labels did. `totalUsers` stays the period's new
    registrations (the "Today showed every user ever" fix stands), shown as "New
    users"; `activeUsers` documented as signed in during the period.
  - 5: a moderator's counts cover their own and unassigned reports, the scope of
    their report list (one `moderatorReports` filter for both).
  - 6: `AdminStatCard` `stale`, from each query's `isRefetchError`.
  - 8: the two offers cards read `total` from the low-pickup and price-violation
    endpoints the page's tabs already call.
- 2026-11-02, review of the above: the low-pickup, price-violation and deleted
  hooks read the body as `{ data, total }`; the backend sends the rows as `data`
  and the count in `meta`, so those three tabs were always empty. One `listPage`
  reader now serves all three. Offer actions (bulk, restore, update expired)
  refresh every offer view. The dashboard shows its error states only when
  nothing ever loaded (`isLoadingError`); a failed refresh keeps the figures,
  marked stale. The ranking applies its limit after dropping orders whose
  establishment is gone.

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
9. Non-blocking, backend, found 2026-11-02: `orders.orderCompletionRate` and
   `completedOrders` count only status `completed`; pickup orders end at
   `picked_up` and delivery orders at `delivered`, so both read about 0. The
   revenue figures use REVENUE_STATUSES for this reason. Not started.
10. Non-blocking, backend: the moderation stats have no card for `rejected` or
    `escalated` reports, so `total` is more than the four cards add up to.
11. Non-blocking, web: a first load that fails shows zeros as real figures on
    drivers (`data ?? NO_DRIVERS`), drivers/cash (`money(n ?? 0)`) and
    organizations (`total ?? 0`), and dashes with no error state on the
    analytics page. drivers/map replaces the page on any error, so it cannot
    show stale figures.
12. Non-blocking, web: the security page builds its query key from `new Date()`
    on every render, so each render is a new query and a failed refresh can
    never show as stale.
13. Non-blocking, web: untranslated English on the offers tabs ("below N% min",
    "x/y bags", "N offers") and the community-goal and donations "Refresh"
    buttons.
14. Non-blocking, no automated check: the "Last 7 / 30 / 90 / 365 days" labels
    against `ROLLING_PERIOD_DAYS`, and `packages/shared/openapi.json` (edited by
    hand on 2026-11-02 for `revenueGrowthRate` and two descriptions, not fetched
    from a running server) against the DTOs. No HTTP spec calls
    `GET /admin/analytics/platform`, so `assertFetchContract` does not cover it.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
