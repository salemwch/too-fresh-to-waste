---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/mobile
  type-check && pnpm --filter @foodwaste/mobile test && pnpm --filter
  @foodwaste/web type-check
---

## Intent

One code per order proves the food reached the person who ordered it, for pickup
and for delivery. Pickup already works this way: the merchant holds the code and
the consumer types it. A delivery closes on the driver's word today. The code
becomes 4 digits. For a delivery, the consumer holds the code and the driver
types it at the door to mark the order delivered. A delivered order counts
everywhere a picked-up order counts (paid, merchant figures, points). Only the
people who may hand over an order can confirm it. Nobody else can learn its
state or lock it.

## The flow (owner, 2026-11-04, restated)

| Order            | Code made         | Who sees it           | Who types it, when                                |
| ---------------- | ----------------- | --------------------- | ------------------------------------------------- |
| Pickup, cash     | at order creation | merchant              | consumer, in the app, at the shop (as today)      |
| Pickup, online   | at order creation | merchant              | consumer, in the app, at the shop (as today)      |
| Delivery, cash   | at order creation | merchant and consumer | driver, in the driver app, at the consumer's door |
| Delivery, online | at order creation | merchant and consumer | driver, in the driver app, at the consumer's door |

- Delivery: the driver goes to the merchant, pays the bill from his cash float
  (as today, `onMerchantPickup`), confirms he collected the order (no code at
  the shop), drives to the consumer, asks for the code, types it, and the order
  is DELIVERED.
- The consumer's order screen for a delivery shows the code (from creation)
  instead of the code-entry field a pickup shows.
- The driver never sees the code: if he could, it would prove nothing.

## How it works today (code read 2026-11-03 / 11-04)

- Code made once at creation: `OrdersService.generatePickupCode`, 6 digits
  (`randomInt(100000, 1000000)`). Shape `PICKUP_CODE_PATTERN` (shared), used by
  the order schema match, `ConfirmPickupDto` (`@Length(6, 6)`), the shared
  `ConfirmPickupSchema`.
- Merchant sees it (dashboard `PickupCodeBlock`, new-order notification). The
  consumer never receives it (`order-response.dto.ts` `ConsumerPickupDetailsDto`
  strips it; receipt and QR routes give it to merchant and admin only).
- Pickup: consumer types it (`ConfirmPickupSection`, length 6) ->
  `PATCH /orders/:id/confirm-pickup`; sets PICKED_UP (cash) or COMPLETED
  (Konnect), `paymentStatus` PAID for cash, stock sold, commission, payout
  ledger + wallet for online, `order.completed`. Five wrong codes lock
  (`trackFailedPickupAttempt`, a read-then-write, not atomic).
- Delivery: `POST /drivers/orders/:id/pickup` -> `onMerchantPickup`
  (DRIVER_ASSIGNED -> OUT_FOR_DELIVERY, commission, merchant paid from the
  float, frozen `driverInstruction`). `POST /drivers/orders/:id/deliver` with
  `collectedCash` -> `onDelivered` (OUT_FOR_DELIVERY -> DELIVERED, stock sold,
  cash record, Payment HELD -> EARNED), then `order.completed`. The driver app
  opens `ConfirmCashSheet` (cash field prefilled with the frozen amount) before
  that call. No code at either step. `onDelivered` never sets the order's
  `paymentStatus`.
- Driver routes return the raw order document, `pickupDetails` included: every
  order in a driver's available pool already carries its code in the response.
- `isCompletedAndPaid` counts a cash delivery as paid only when the driver
  recorded the collection in full (`shortfall` 0).

## Findings

1. confirm-pickup has no `@Roles` guard: any signed-in account reaches it.
2. Its lock, status and code-expiry answers come before any ownership check.
3. Role rules exist for CONSUMER and MERCHANT only; driver, moderator, admin and
   location manager confirm with the code alone.
4. Their wrong codes lock someone else's order.
5. Driver responses carry the code (pool, accept, active, history).
6. The failed-attempt counter is a read-then-write: concurrent wrong codes
   undercount.
7. Delivered-path audit (2026-11-04; leaderboard, sustainability, analytics,
   admin-analytics and the web socket schema re-read by hand):
   - Root cause: `onDelivered` never sets `paymentStatus`, so a cash delivery
     stays PENDING for good; every `paymentStatus: PAID` filter skips it.
   - Status lists without DELIVERED (hand-written `[PICKED_UP, COMPLETED]`
     instead of `FULFILLED_STATUSES`): `leaderboard.service.ts` 41/62/147,
     `leaderboard-cache.service.ts` 67 (scores drop after each rewarm),
     `leaderboard-management.service.ts` 142, `loyalty.service.ts` 237 (bags
     backfill), `sustainability.service.ts` 64/166/226/279 (merchant bags, CO2,
     goal), `analytics.service.ts` 768, `establishment-management.service.ts`
     922/1006/1051/1109 (completed, revenue, popular offers, retention).
   - `admin-analytics.service.ts` 425/453: completion counts only `completed`
     (leaves out PICKED_UP as well as DELIVERED).
   - Web `use-merchant-orders-socket.ts` 22-40: the status enum lacks
     driver_assigned / out_for_delivery / delivered, so those live updates are
     dropped and the merchant sees a stale status until a refetch.
   - Web `orders-page.tsx`: "pickup confirmed" banner (432/651) and
     `PaymentIndicator` (140-190) know only pickup; a delivered cash order reads
     "pay at pickup".
   - Mobile `OrderCard.tsx` 62-75: no chip for driver_assigned /
     out_for_delivery / delivered; `orderStatus.ts` 83 `isPickedUp` leaves out
     DELIVERED, so order details shows no "received" card.
   - Unsure, to check while fixing: `websocket/gateways/order.gateway.ts` (no
     DELIVERED case; may be unused); payout / wallet readers of `paymentStatus`.
     Delivery has no wallet step by design (the driver pays the merchant at the
     shop).

## Tasks & Acceptance

Backend

- [x] New orders get a 4-digit code, leading zeros included
      (`randomInt(0, 10000)`, padded); every check accepts 4 or 6 digits so an
      open 6-digit order still confirms.
- [x] confirm-pickup: consumer, merchant, location_manager, admin only; driver
      and moderator 403 before anything is read. Ownership first; a stranger
      gets 403 without learning lock, status or expiry and never counts an
      attempt.
- [x] Failed attempts counted atomically (`$inc`), lock at 5, for pickup and
      delivery alike.
- [x] Consumer order responses carry the code for their own delivery orders
      only; never for a pickup.
- [x] Driver responses never carry the code (any status).
- [x] `POST /drivers/orders/:id/deliver` requires the code: wrong code -> 400
      and an attempt counted, 5 -> locked (support unlocks, as pickup); right
      code -> DELIVERED in today's `onDelivered` transaction, once.
- [x] A delivered cash order sets `paymentStatus` PAID in the same transaction,
      as a cash pickup does.
- [x] Every delivered-path gap from the audit fixed (finding 7): each
      hand-written list imports one shared constant (`FULFILLED_STATUSES`, or a
      sibling for "fulfilled and paid"), with a spec per reader proving a
      delivered order counts.
- [x] Real-MongoDB HTTP specs, red first: role x owner x right / wrong code for
      pickup and delivery; strangers never lock; drivers never see a code;
      consumer sees only their delivery's code.

Mobile

- [x] `ConfirmPickupSection`: 4 digits (6 accepted for an open old order); copy
      in en / fr / ar.
- [x] Consumer order details and order-success modal, delivery: the code shown
      large, "Give this code to your driver when he arrives".
- [x] Driver: once the order is out for delivery, the active-order screen itself
      shows the code field (4 digits; 6 for an old order) and the "Delivered"
      button under it; no sheet, no cash field (`ConfirmCashSheet` goes). Wrong
      / locked errors shown under the field, translated.
- [x] Consumer: the code is a card on the order screen itself, no extra step.
      Owner rule 2026-11-04: fewest screens.

Web

- [x] Merchant `PickupCodeBlock` and the landing sample show 4 digits.

## Decisions

- 2026-11-03: pickup-roles fix after #169; admin may confirm (support closing an
  order).
- 2026-11-04 (owner): one code per order, made at creation, 4 digits. Pickup
  unchanged. Delivery: merchant and consumer see the code; the driver types the
  consumer's code at the door to mark it delivered. No code at the shop.
- 2026-11-04 (owner): orders placed before the change keep their 6-digit code
  until they are collected or expire.
- 2026-11-04 (owner): role fix and delivery code in one branch and one PR
  (`feat/order-handover-code`).
- 2026-11-04 (owner): app and API ship at once.
- 2026-11-04: an earlier restatement had the roles reversed (driver sees the
  code, consumer types it). Withdrawn; the table above is the owner's flow. The
  cash answer given against that version ("code alone closes it") is re-asked
  below.

- 2026-11-04 (owner): no cash confirmation. A driver never collects less than
  what is due: the consumer pays the full amount at the door, and a delivered
  order is the proof he got it. The right code marks the order DELIVERED and
  records the collection as the full amount due, confirmed; a cash delivery is
  then PAID. The driver's cash field (`ConfirmCashSheet` amount, short / over
  warnings) goes; the sheet asks for the code only. Rejected: driver confirms
  the amount (recommended by me, declined).

- 2026-11-04 (reports part): every report reads `FULFILLED_STATUSES`; the
  establishment monthly revenue and popular offers no longer count CONFIRMED
  (food not yet handed over can still be cancelled; READY_FOR_PICKUP was never
  counted). Rejected: keep CONFIRMED and add DELIVERED. Report specs call the
  services on real MongoDB directly, as the existing sustainability / analytics
  specs do.

- 2026-11-04 (apps part): mobile `isOrderExpired` no longer time-expires
  out_for_delivery, handed-over or closed orders, mirroring backend
  NOT_EXPIRABLE (otherwise the code card hides mid-delivery). The delivery code
  is hidden in PENDING_PAYMENT. All delivery failures show inline under the
  field. Web `MerchantOrder` gained `deliveryMode`. `apps/mobile` Order extends
  the shared type locally until shared gets `deliveryCode`. To review.

- 2026-11-05 (location manager part, 017a00ab, 8bd4e7c8): a location manager's
  order stats are cached under the establishment id, not their user id. An
  offer's `establishmentId` cannot change after creation, for anyone (admin
  included): `UpdateOfferDto` no longer takes it. Rejected: let an admin move an
  offer (the orders, stock and commission already point at the first shop).
- 2026-11-05 (45a82039): payment lists are scoped by role after every filter:
  consumer their own, merchant their shops', admin all; any other role, or a
  consumer or merchant without an id, gets 403 rather than an unscoped list. The
  id filters are validated as ObjectIds and cast (`$match` never matched them as
  strings, so the admin filters returned nothing).
- 2026-11-05: a location manager opens and acts on their own point's orders
  (detail, receipt, QR, cancel, extension, approve-expiration) through the same
  `handlesOrder` rule as confirm-pickup and unlock, with the merchant view.
  Under the owner's location-manager instruction above; no new rule.
- 2026-11-05 (3a12c80d, fc0b79c8): approve-expiration filters the named ids
  through `handlesOrder` for every role (a merchant behaves as before); an order
  the caller does not handle answers like an id that does not exist; a location
  manager with no assignment gets 403 before anything is read. Rejected: refuse
  the whole batch (changes the merchant's answer), 403 for a location manager
  only (two rules). `findById` no longer admits any role whose id equals the
  order's `merchantId`; it admits the customer or `handlesOrder`. No
  `assertFetchContract` on these six routes: none documents a 200 body yet.
- 2026-11-05 (owner): a location manager is a sell point with every feature of
  an establishment for their own point (offers, orders including ready for
  pickup, stock, reviews, stats, the point's settings); they cannot create
  another establishment. Money: they see their point's wallet and the commission
  it owes; paying the subscription, the legal documents and the team
  (organizations) stay with the company owner. Rejected: everything (manager
  pays and uploads documents), nothing (owner only sees money).
- 2026-11-05 (761e1856..041df6ef): a location manager has the merchant features
  on their point: offers (created with `merchantId` = the point's owner),
  inventory (bulk update checks every item before writing), reviews,
  `PATCH :id/status`, wallet and commission (read), subscription status (read),
  the point's settings and stats. `legalDocuments` in their PATCH are dropped
  like the status field. `assertMayManage` takes `'owner' | 'point'` work rather
  than a second guard. An admin keeps 403 on the manager money and subscription
  routes (never in their roles). Shared fixture:
  `test/helpers/location-manager-points.ts`.
- 2026-11-05 (lens fix wave B, 85a3b947..77d8c72c): inventory create checks the
  establishment exists (404) and the offer is of that point (400
  `OFFER_NOT_YOURS`); confirm-sale has a DTO and the order must be of the item's
  point (400 `ORDER_NOT_YOURS`); bulk stock runs check and writes in one
  transaction. Check order: scope 403, then 404, then 400, so a 404 never tells
  an outsider which ids exist. Moderators get 403 on inventory (least privilege;
  not moderation work). Web: a location manager reaches Payments; the plan
  button is hidden for them (subscription payment is the owner's).
- 2026-11-07: every task checked against the code and ticked (all were done; the
  boxes had not been updated). master merged in (79f510a8, not rebased: the
  branch was pushed); three conflicts, each two additions side by side, kept
  both, migrations in date order. The merge left master's spinner allowlist
  entry for `ConfirmCashSheet`, which this branch deleted; removed (2b44c77e).
- 2026-11-07 (owner asked for the five Dependabot alerts after the PR): folded
  into this PR rather than a second one, as a second PR or a push to this one is
  another full CI run (lockfile changes run everything). Details in
  `docs/decisions/dependency-history.md` (2026-11-07).

## API contract (fixed before the work is split)

- `PATCH /orders/:id/confirm-pickup`: body unchanged; `pickupCode` is 4 or 6
  digits (shared `PICKUP_CODE_PATTERN` = `/^(?:[0-9]{4}|[0-9]{6})$/`).
- Consumer order views (list, detail): top-level `deliveryCode?: string`,
  present only when the caller is the order's customer and `deliveryMode` is
  `delivery`. Never in a pickup, never for anyone else. `pickupDetails` stays
  without the code for consumers.
- Driver order views (pool, accept, pickup, deliver, active, history, fail,
  unassign): never `pickupDetails.pickupCode` or `pickupDetails.qrCode`.
- `POST /drivers/orders/:id/deliver`: body `{ deliveryCode: string }` (4 or 6
  digits, required). Wrong code: 400 `DELIVERY_CODE_INVALID`, attempt counted.
  Five wrong: 403 `DELIVERY_LOCKED` (support unlocks through the existing unlock
  route). Right code: DELIVERED, collection = full amount due,
  `collectionConfirmedByDriver: true`, cash order `paymentStatus` PAID, all in
  the existing `onDelivered` transaction. `collectedCash` is no longer read.

## Open questions

- Non-blocking: the consumer cannot give the code (no phone, someone else at the
  door). Default unless the owner says otherwise: no override; the driver uses
  "Report a problem" as today, or support unlocks / closes it.
- Non-blocking: the merchant QR path has no client. Keep or remove.
- Noticed during the apps part (copy on delivery orders; to fix in this branch):
  - `ConfirmPickupSection` expired copy says "pickup window" on a delivery order
    past `expiresAt` before pickup.
  - Web `PickupCodeBlock` waiting copy "confirm on their app" is wrong for a
    delivery order.
  - `orderStatus.ts` header still says delivery is not implemented;
    `commission-settlement-model.md` still names `ConfirmCashSheet`.
- To fix in this branch, read in the code 2026-11-05 (fix wave after the
  lenses):
  - `unlockPickup` compares `merchantId` only, though its route allows admin and
    location manager: support cannot clear a locked delivery, and the
    `DELIVERY_LOCKED` copy sends people to support.
  - `isValidCode` accepts `qrCode` from any role, and consumers receive their
    own `qrCode` (`ConsumerPickupDetailsDto`, `GET :id/qr-code`): a consumer can
    close their own pickup without the merchant's code. Reproduce red first.
  - Delivered cash orders from before this branch stay `paymentStatus` pending,
    so every PAID report still skips them: needs a data migration.
- Four lenses run 2026-11-05. Fix wave, same branch (extends the API contract):
  `pickupLocked` on consumer, merchant and admin order views; list rows carry
  `deliveryMode` and `paymentDetails.method`; the attempt that locks answers the
  locked error itself; a repeated deliver is an idempotent 200.
  - Backend: credentials per role (consumer code only; merchant QR must match);
    `unlockPickup` per role; migration for old delivered cash orders;
    `isCompletedAndPaid` reads PAID for every delivery; idempotent deliver;
    locked answers; READY_FOR_PICKUP refused on delivery orders;
    `orders:stats:*` cleared on delivery; establishment revenue on subtotal;
    `AppVersionGuard` on deliver and confirm-pickup; missing tests from lens 4;
    stale docs.
  - Apps: locked states; driver screen stale order, double tap, keyboard, paste;
    `NOT_EXPIRED_BY_TIME` gains PENDING_PAYMENT; modal uses the shared expiry;
    poll while a driver has the order; delivery copy; web payment chip on closed
    orders, `refunded` in history; unlock buttons (admin any, merchant pickup).
- Left for the owner, not started:
  - The code lives only in the app. A push when the driver collects could carry
    it for a consumer who is not looking at the order. A consumer with no phone
    has no code: driver's exit is "Report a problem", which cancels the order.
  - The merchant sees the code and the driver stands at the same counter, so a
    merchant could tell a driver. Accepted by the design; there is no shop code.
  - On a 6-digit order the button enables at 4 digits, and tapping there spends
    an attempt (old orders only, gone within a day).
  - Offline refund of a delivered cash order is API only and leaves the driver's
    cash record COLLECTED (`recordOfflineRefund`, predates this branch).
  - Admin wrong codes count attempts; location manager and admin confirm with
    the code alone; `GET /orders` unscoped for a location manager.
  - Merchant socket event has no emitter; the dashboard polls every 60 s.
  - Consumer confirm-pickup shows a network failure as "invalid code"
    (`OrderDetailsScreen`, `OrderSuccessModal`; predates this branch).
  - A consumer's locked pickup is not polled: the merchant's unlock shows on the
    next focus.
  - Driver footer `paddingBottom` ignores `insets.bottom` under edge-to-edge;
    the keyboard lift needs the device pass (small phone, largest font).
  - `apps/web/src/types/dashboard.ts:151` commission comment is stale for
    delivery.
- 2026-11-05 (owner): fix it in this branch. A location manager runs one point
  of a company with several (Sousse, Monastir, Nabeul), assigned by the owner by
  email; they see and act on that point only, never the owner's other points.
  Every location-manager route is audited and scoped through
  `resolveEstablishmentScope` / `handlesOrder`.
- Security, predates this branch (raised 2026-11-05): `GET /orders` for a
  location manager has no scope at all (`OrdersService.buildQuery`): any
  location manager lists every order on the platform, with customer names and
  items. Proven by `order-handover-code.integration.spec.ts` ("a location
  manager elsewhere" receives the row). Codes are kept off their list rows until
  it is scoped.
- Fixed 2026-11-05 (2aa7427e): the merchant's order card reads the code from the
  list row, which never carried it; list rows now carry it to the order's
  merchant and to an admin only.
- Fixed 2026-11-05 (b6b90e0e): the merchant's code block told them to write the
  code on the bag, on delivery orders too, where the driver would read it.
- Gates on the whole branch, run 2026-11-07 after the merge of master: backend
  `check:all`, full `test:db:local` (176 suites, 4588 tests), mobile full suite
  (7519), web tests, both type-checks, web `check:design` and `check:bundle`,
  mobile `check:release-bundle`: all green. Still the owner's: the device pass
  en / fr / ar (driver code at the door, consumer code card, merchant code
  block).
- Noticed during the reports part, outside this scope (not started):
  - admin `getMostPopularCategories` looks up `$offerId` on orders (the field is
    `items.offerId`): category revenue is always 0.
  - establishment stats compute monthly revenue, popular offers and retention,
    then `EstablishmentMapper.toStatsInterface` drops all three (3 wasted
    queries per call).
  - establishment and admin order-stats revenue sum `pricing.total`, which
    includes the delivery fee (the merchant's food is `pricing.subtotal`).
  - sustainability, establishment stats and admin analytics window by
    `createdAt`, not completion time.
  - `websocket/gateways/order.gateway.ts` is injected nowhere (dead code).
- Noticed during the location-manager part, outside this scope (not started):
  - Sustainability tier, goal, carbon and social figures match a location
    manager's own user id, so they always show zeros.
  - `GET /orders` as DRIVER or MODERATOR throws a plain `Error`: 500, not 403.
  - Admin `getOrderStats` also counts the admin's own customer orders.
  - Payment cursor compares `createdAt` alone: two payments in the same
    millisecond, one on each side of a page, and the second is skipped. Needs a
    `(createdAt, _id)` cursor.
  - `PATCH :id/status` admits MERCHANT and ADMIN only: a location manager cannot
    mark their point's order ready for pickup. Owner question.
  - `GET /orders/:id` picks the view by role, not relationship: a merchant or
    location manager reading an order they placed as a customer gets the
    merchant view (pickup code and commission included).
  - cancel writes `cancelledBy`, not on the Order schema (strict mode drops it).
  - approve-expiration `orderIds` and pickup-extension `approved` have no DTO: a
    missing `orderIds` answers 500.
  - An admin cannot approve a pickup extension or an expiry (predates this).
- Noticed in lens fix wave B (not started):
  - confirmSale / releaseStock read then update: two concurrent calls can both
    pass the stock check. Needs a conditional `$gte` update.
  - confirmSale accepts a cancelled order; reserveStock does not check the order
    is of the point.
  - Bulk stock with a duplicate id writes twice (predates).
  - Inventory create accepts a suspended or soft-deleted establishment.
  - The merchant shell does not gate typed URLs by role
    (`isNavPathAllowedForRole`): a manager can open `/merchant/organization` by
    URL (the backend still refuses its calls).
  - The banner still says "Choose a plan to reactivate" to a manager above the
    owner note.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
