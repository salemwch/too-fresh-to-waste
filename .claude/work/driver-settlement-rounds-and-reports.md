---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local && pnpm --filter @foodwaste/web type-check && pnpm --filter
  @foodwaste/web test && pnpm --filter @foodwaste/web check:design && pnpm
  --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile test
---

## Intent

Drivers carry the platform's money: at pickup they pay the store its share in
cash. The owner wants every store's commission debt collected through those
pickups, in bounded rounds, with the platform's 19% charged on every order, and
the driver told before accepting roughly what they will pay the store. Drivers
also need to report problems (customer not answering, wrong address...) without
cancelling the order, with their GPS position saved, and the admin needs every
detail of a report on a map. The web verify-email page's dead `?status=` branch
goes too.

## Constraints

- Builds on `.claude/work/commission-settlement-model.md` (V2 engine,
  `decideCommission`, frozen at the driver's pickup inside `markPickedUp`'s
  transaction). Only `CommissionService.applyForOrder` and `reverseForOrder`
  write `Establishment.commissionDue`.
- Invariant kept: `sum(accrued) - sum(settled) +- reversals = commissionDue`
  (`commission-scenarios.spec.ts`, admin summary drift = 0).
- Delivered = paid in full (no short collection). Failed delivery after pickup:
  the sale and its commission stand (model doc Q4).
- A report never changes the order's status; failing a delivery stays the
  separate `fail` action.
- Location is personal data: the driver trail is kept per order only while the
  driver is on it, shown to admins only.

## Tasks & Acceptance

- [x] T0 `COMMISSION_MODEL_EFFECTIVE_AT=2026-11-11T00:00:00+01:00` on Render
      (owner 2026-11-11; set by me through the Render connector).
- [x] T1 Settlement rounds (backend): `Establishment.commissionCollecting` (the
      part of `commissionDue` being collected now). A TFTW-controlled order
      settles when a round is open (`collecting > 0`) or `due >= 5`; a new round
      takes the whole balance; `settled = min(round, subtotal)`; the order also
      accrues its own 19%, which waits outside the round. Round ends at 0.
      Refunds and credits keep `0 <= collecting <= max(due, 0)`. Every worked
      example below is a test row.
- [x] T2 Store sees both numbers: the statement API (`commissionCollecting`,
      `commissionWaiting`, `settlementThreshold`) and the web settlement card.
      The admin commission list follows with the admin wave (T6).
- [x] T3 Driver estimate: the available-orders list and order detail carry the
      store name and `payMerchantEstimate` (from T1's rule, read-only, labelled
      an estimate, final at pickup). Mobile detail screen shows "You'll pay the
      store about X TND".
- [x] T4 Driver reports: `POST /drivers/orders/:id/reports` (reason, note, GPS
      required) from accept to finish, order status unchanged; stored with the
      driver's position, time, and server-computed distance from the customer's
      pin and from the store. `fail` also records GPS + distance.
- [x] T5 Per-order driver trail: heartbeats while the driver holds an order are
      appended to that order's trail (capped), so the admin sees the route.
- [x] T6 Admin: report list + detail with a map (driver position at report,
      customer pin, store, trail), reason, note, call info, order and people;
      failed deliveries show their reason and note too.
- [x] T7 Mobile driver: "Report a problem" from accept onward, sends GPS.
- [x] T8 Web `/verify-email`: drop the `?status=` branches only the removed
      backend GET produced.

## Worked examples (owner, 2026-11-11) - TFTW-controlled orders

| Step                             | Pays store | Collecting | Waiting | Due  |
| -------------------------------- | ---------- | ---------- | ------- | ---- |
| Store owes 5.70 (round opens)    |            | 5.70       | 0       | 5.70 |
| Order 2.00                       | 0.00       | 3.70       | 0.38    | 4.08 |
| Order 10.00 (round ends)         | 6.30       | 0          | 2.28    | 2.28 |
| Order 10.00 (2.28 < 5: NORMAL)   | 10.00      | 0          | 4.18    | 4.18 |
| Order 10.00 (4.18 < 5: NORMAL)   | 10.00      | 0          | 6.08    | 6.08 |
| Next order opens a round of 6.08 |            |            |         |      |

## Decisions

- 2026-11-11 (owner): the start date is today, midnight Tunis time; not launched
  yet.
- 2026-11-11 (owner), **reverses the 2026-09-24 "a SETTLEMENT order does NOT
  accrue 19%"** in the model doc: every order pays its own 19%, including one
  used to collect. Reason: with collection from every next order, skipping the
  19% would leave the platform about half of it on delivery-heavy stores.
- 2026-11-11 (owner): collection runs in rounds. A round opens at 5 TND or more
  and takes the whole balance at that moment; it continues on every next
  TFTW-controlled order, whatever its size, until it reaches 0. The 19% added
  meanwhile waits and becomes the balance when the round ends; a new round opens
  only when that reaches 5 again. Rejected: one balance collected until 0 (each
  order's 19% keeps it from ever finishing).
- 2026-11-11 (owner): online orders follow the same rule when online payment is
  on (TFTW holds the money and keeps the amount).
- 2026-11-11 (owner): the store sees both numbers ("being collected now", "added
  since").
- 2026-11-11 (owner): the driver sees an estimate ("about X TND, final at
  pickup"), not the store's balance (a store's debt is its own business).
- 2026-11-11 (owner): report design approved: no cancel, GPS at report, distance
  from the pin, per-order trail, admin map with all details. The customer's live
  location is not collected (consent and privacy); the checkout pin plus the
  driver's distance from it answers "did the driver go there".
- 2026-11-11 (engineering): `waiting` is derived (`due - collecting`), never
  stored, so the two numbers cannot drift from the total.

- 2026-11-11 (engineering), driver contract (T3-T7):
  - **Estimate**: `CommissionService.estimateMerchantPay` is read-only, takes
    one batched `$in` read of establishments, and runs `decideCommission` on the
    current balance and round. When the model is inactive, or the order has no
    `paymentControl`, the estimate is the subtotal. Available orders and the
    active order before pickup carry `payMerchantEstimate`. After pickup the
    final figure is `driverInstruction.payMerchant`. Both lists populate the
    store's `name`.
  - **Reports** are their own collection (`driver_reports`), not `OrderIssue`,
    which is the customer-to-store case flow. A row is `kind: REPORT`
    (`POST /drivers/orders/:id/reports`, status unchanged) or `kind: FAILURE`
    (written by `fail` in the same transaction). Each row stores the GPS point,
    the server-computed distances to the customer's pin and to the store, and
    the order status at the time. Admins mark a row reviewed.
  - **Trail**: a separate `driver_trail_points` collection rather than an array
    on the order (backend rule: cap or move). The heartbeat appends one point
    while the driver holds an order. A TTL of 90 days applies, since location is
    personal data.
  - **Rename**: the mobile post-pickup button "Report a problem" opens the
    `fail` flow, which cancels the order. It is renamed "Can't complete
    delivery", and "Report a problem" becomes the new report that does not
    cancel.

- 2026-11-12 (engineering), review wave (lenses 1 and 4 over the branch):
  - Drivers never receive `order.commission`, which holds the store's balance
    and round.
  - Reports carry a client `clientReportId` (uuid v4, unique per driver). A
    retry returns the stored report, so a lost response never files twice.
  - The admin review claims OPEN reports only, so the first reviewer wins.
  - The report map shows only the reporting driver's latest 1000 points, with
    truncated and expired flags.
  - The merchant statement's waiting is summed per location as
    `max(due, 0) - collecting`; the net `commissionDue` is unchanged. The
    statement also carries `roundsActive`.
  - Accepted, not fixed:
    - The estimate uses the store's balance now, so two held orders of one store
      can both show the same reduction. The copy says final at pickup.
    - The 20-report cap is a count, so two parallel reports at 19 can both pass.

- 2026-11-12 (owner asked to fix it), **reverses "the 20-report cap is a
  count"** above: each REPORT row takes a numbered `slot` (1 to 20), unique per
  order and driver (`uniq_driver_reports_slot`, partial on a number). A report
  that loses a place counts again and aims past the place it lost, so reports
  racing for the 20th give one 20th and the rest DRIVER_REPORT_LIMIT_REACHED.
  Rows from before the slot count but hold none; no backfill (the index is
  partial and the count still sees them). Rejected: a counter document per order
  and driver with a conditional `$inc` in a transaction (a second collection and
  a transaction for what one index holds); a counter on the order (a report
  never touches the order).

## Open questions

- (non-blocking) A merchant-controlled cash pickup order during a round accrues
  to `waiting` like any other order (no driver to collect through).
