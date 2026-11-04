---
status: in-progress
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

- [ ] New orders get a 4-digit code, leading zeros included
      (`randomInt(0, 10000)`, padded); every check accepts 4 or 6 digits so an
      open 6-digit order still confirms.
- [ ] confirm-pickup: consumer, merchant, location_manager, admin only; driver
      and moderator 403 before anything is read. Ownership first; a stranger
      gets 403 without learning lock, status or expiry and never counts an
      attempt.
- [ ] Failed attempts counted atomically (`$inc`), lock at 5, for pickup and
      delivery alike.
- [ ] Consumer order responses carry the code for their own delivery orders
      only; never for a pickup.
- [ ] Driver responses never carry the code (any status).
- [ ] `POST /drivers/orders/:id/deliver` requires the code: wrong code -> 400
      and an attempt counted, 5 -> locked (support unlocks, as pickup); right
      code -> DELIVERED in today's `onDelivered` transaction, once.
- [ ] A delivered cash order sets `paymentStatus` PAID in the same transaction,
      as a cash pickup does.
- [x] Every delivered-path gap from the audit fixed (finding 7): each
      hand-written list imports one shared constant (`FULFILLED_STATUSES`, or a
      sibling for "fulfilled and paid"), with a spec per reader proving a
      delivered order counts.
- [ ] Real-MongoDB HTTP specs, red first: role x owner x right / wrong code for
      pickup and delivery; strangers never lock; drivers never see a code;
      consumer sees only their delivery's code.

Mobile

- [ ] `ConfirmPickupSection`: 4 digits (6 accepted for an open old order); copy
      in en / fr / ar.
- [ ] Consumer order details and order-success modal, delivery: the code shown
      large, "Give this code to your driver when he arrives".
- [ ] Driver: once the order is out for delivery, the active-order screen itself
      shows the code field (4 digits; 6 for an old order) and the "Delivered"
      button under it; no sheet, no cash field (`ConfirmCashSheet` goes). Wrong
      / locked errors shown under the field, translated.
- [ ] Consumer: the code is a card on the order screen itself, no extra step.
      Owner rule 2026-11-04: fewest screens.

Web

- [ ] Merchant `PickupCodeBlock` and the landing sample show 4 digits.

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
- Gates still to run on the whole branch: full `test:db:local`, mobile full
  suite after adb02e03, web `check:bundle`, mobile `check:release-bundle`,
  device pass en / fr / ar.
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
