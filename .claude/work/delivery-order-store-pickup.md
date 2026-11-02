---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all; pnpm --filter @foodwaste/web
  type-check; pnpm --filter @foodwaste/mobile type-check
---

## Intent

A delivery order must never be closed as a store pickup. On 2026-11-02 order
6ae8f21412338a33366d771e (pay_on_delivery, so a delivery order) had no driver
yet; the customer confirmed it with their own pickup code while it was
CONFIRMED. It became PICKED_UP with a V2 NORMAL commission recorded as
TFTW-controlled, but merchant earnings count a delivery order from
`driverPickedUpAt`, which stayed empty: the merchant dashboard showed one sale
of two. The merchant orders page also showed "0 Completed Today".

## Constraints

- The driver handoff (`DriverCashService.onMerchantPickup`) is the only way a
  delivery order leaves the shop; `confirmPickup` is for store pickups only.
- Production data changes only through a script the owner runs, dry run first.
- No ledger row and no balance change in the correction: `commissionDue` already
  holds the accrual.

## Tasks & Acceptance

- [x] Backend: `confirmPickup` refuses a delivery order with a translated error
      (en/fr/ar) before the code is checked; the atomic write filter excludes
      delivery orders. Real-MongoDB test, red first.
- [x] Mobile: the customer's confirm-pickup section is never offered on a
      delivery order; predicate tested across every status x deliveryMode.
- [x] Web: "Completed Today" counts orders handed over on the Tunis day.
- [x] Script `maintenance:delivery-collected-in-store` built, run as a dry run,
      then dropped (Decisions, 2026-11-03). It listed 2 orders, wrote nothing.

## Decisions

- 2026-11-02, owner: refuse store pickup of a delivery order (rejected:
  converting it to a pickup at confirmation - more surface, and money records
  would have to be rewritten at runtime).
- 2026-11-02, owner: correct order 6ae8f214 in production. Done as a generic
  script over every order closed this way, not a one-off by id, so any other
  such order is found too.
- 2026-11-02: the code is `PICKUP_DELIVERY_ORDER`, checked after the ownership
  checks (a stranger must not learn how an order is fulfilled) and before the
  code (no failed attempt, no lock); the write filter repeats it.
- 2026-11-02: mobile gates both the order details section and the post-checkout
  `OrderSuccessModal`, which showed the pickup-code form on every order.
- 2026-11-02: "Completed Today" reads `useSalesSummary('today').total.orders`
  (rejected: adding handover times to `ORDER_LIST_FIELDS` and counting the
  list - one page of 50, and a second definition of "handed over"). Unknown
  shows `MISSING_COUNT`, never 0. It counts a delivery at the driver's
  collection, as earnings do.
- 2026-11-02: production dry run found 2 orders, both refused by the first
  script: 6ae234d5 (28 Oct, subtotal 4.5, fee 10, NORMAL) and 6ae8f214 (today,
  subtotal 3, fee 2, SETTLEMENT: 3.000 of the shop's debt cleared with money
  TFTW never held, and the 0.570 accrual never made).
- 2026-11-02, owner: both are the owner's own test orders; the customer paid the
  food only, cash, at the counter. Correct both to that.
- 2026-11-02: the correction moves money only through CommissionService (the
  refund reversal with a correction reason, then a fresh decision as
  MERCHANT-held cash, original appliedAt kept), in one transaction with the
  order fields and the fee removal. Rejected: raw ledger writes in the script (a
  second copy of the money rules), and leaving the test orders (the shop's debt
  stays 3.570 low and every report reading those days stays wrong).

- 2026-11-03: correcting through the ledger needs an `ADJUSTMENT` row and a
  refund path that undoes an order's current figures: the ledger is unique on
  (orderId, type) and platform references are unique, so a second accrual or a
  reversal-then-redecide cannot be written (6ae234d5) or leaves the order
  unrefundable (6ae8f214). The owner chose that design, then dropped the
  correction: there is no real data before launch and the owner clears the
  production database then. The two test orders stay as they are until that
  wipe; the fix that stops new ones is what ships. The script is not committed.

## Open questions

- (non-blocking) A customer who comes to the shop for a delivery order now has
  no path but cancellation by the merchant. Product may want a "switch to
  pickup" action before a driver is assigned.
- (non-blocking) Mobile shows a delivery order with pickup wording: a "Pickup
  details" card, the expired pickup-code card, no address or driver.
- (non-blocking) The orders page "Active" / "Awaiting Pickup" chips count one
  page of 50 and show 0 while loading; "Awaiting Pickup" leaves out reserved.
- (non-blocking) `ORDER_LIST_FIELDS` drops `paymentDetails`, so web
  `isOnlinePayment` relies on `pending_payment` alone.
- (non-blocking, existing bug) A partial refund followed by a full refund of the
  same order fails today: the ledger allows one REVERSAL row per order
  (`uniq_commission_ledger_order_type`), hit at
  order-management.service.ts:544/630 and driver-cash.service.ts:434.
- (non-blocking) Nothing writes a ledger `ADJUSTMENT` yet, so a real order whose
  commission was decided wrongly has no correction path. Needed before launch if
  any such case can occur.
