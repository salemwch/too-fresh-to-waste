---
paths:
  - 'apps/**/*.ts'
  - 'apps/**/*.tsx'
  - 'packages/shared/**'
---

# Domain Patterns

Moved from CLAUDE.md (2026-10-25): rules every app must agree on.

## Order Expiration

- `expiresAt = offer.availableUntil + 30 min` (`ORDER_GRACE_PERIOD_MS`)
- Pickup code validity = `order.expiresAt`

## Delivery & the driver role

`deliveryMode: 'pickup' | 'delivery'` (default `pickup`). Separate status
chains:

```
pickup:   PENDING → RESERVED → CONFIRMED → READY_FOR_PICKUP → PICKED_UP
delivery: PENDING → CONFIRMED → DRIVER_ASSIGNED → OUT_FOR_DELIVERY → DELIVERED
```

**Pricing** (computed once at order creation in
`orders/utils/order-pricing.util.ts`):

```
Customer pays = subtotal + deliveryFee
Food → merchant 81%, platform 19%    Delivery fee (distance bands) → driver 80%, platform 20%
```

- Pickup: `deliveryFee` is 0. Settlement splits `pricing.subtotal`, never
  `total`.
- Charity donation: `subtotal * 0.19 * 0.05` = 0.95% of subtotal (from platform
  margin).
- The delivery split is `DELIVERY_DRIVER_SHARE` (default 0.8), via
  `splitDeliveryFee` in `packages/shared`. The old flat 3.00 / 1.00 split and
  the `MAX_DELIVERY_KM` hard gate are both gone.
- The food 81/19 line is being replaced by the commission-settlement model - see
  `.claude/work/commission-settlement-model.md`.

**Geozones** carry their own `deliveryFee`, `minimumOrder`,
`defaultSearchRadius`, `timezone`, currency, and boundary polygon.

**Stale deliveries auto-release** via Bull queue
(`auto-unassign-stale-delivery`), but only **before pickup**
(`DRIVER_ASSIGNED`). After pickup the driver holds the food and the cash, so the
order is never released; it shows as `STALE_UNDELIVERED` on the admin
driver-cash reconciliation. Every unassignment appends to an audit array with an
`auto` flag.

**Deadlines live in MongoDB; queues only make them punctual.** A delayed Bull
job is lost if Redis loses its data, so each one has a 5-minute catch-up sweep
reading MongoDB: delivery timeouts (`DriversService.releaseOverdueAssignments`),
the 2-hour pickup reminder (`PickupReminderService`, at most once via
`order.pickupReminderSentAt`), and scheduled establishment reactivation
(`metadata.scheduledReactivation`, sweep only). New delayed work follows the
same rule. See `.claude/work/durable-deadlines.md`.

## A user row is never removed

Orders, payments, refunds, reviews, issue reports and payouts point at the user
by id. Closing an account (`UsersService.softDelete`) keeps the row and its data
for 30 days so an admin can restore it; the daily
`ClosedAccountAnonymizationTask` then anonymises it. Erasing now (privacy
`anonymization` / `complete_deletion`, admin hard delete) is
`UsersService.eraseAccount`: anonymised at once. Every anonymisation is the one
pipeline update in `users/utils/account-anonymization.util.ts`, run with
`{ timestamps: false }` so a rerun changes nothing - never
`$set: { field: undefined }` (Mongoose drops it). Closing and erasing go only
through those two methods: the admin status endpoint refuses DELETED /
ANONYMIZED. A lost `admin.user.deleted` is republished by the daily task from
`erasureNotifiedAt`. See `.claude/work/account-closure-anonymisation.md`.

## Establishment Population

`order.establishmentId` can be `string` OR populated object. Always use
`getEstablishmentName()` / `getEstablishmentImage()`.

## User Profile Image

Two fields: `avatar` (legacy) + `profileImage` (newer). Resolution:
`profileImage > avatar > null`.

## Loyalty

- "Save a Bag" (+10 pts); `totalBagsSaved` tracks bags; `totalOrdersCount`
  tracks orders
- `addPoints()` only increments counters when `orderId` is present

## Donation Goal Auto-Rotation

Goals: `TSHIRTS → PANTS → SHOES → CHILDREN_STUDIES → MEDICINE`, then the next
round starts again at TSHIRTS: the pool never ends and has no calendar (owner,
2026-11-18). A pool round (stored as `season`) is not a big prize season; the
two systems are independent. Formula: `subtotal * 0.19 * 0.05`. Overflow
cascades to the next goal. No pool is created at boot or by a read: the write
that finds no ACTIVE pool opens the next one, continuing from the newest.
`DonationPoolStatus`:
`ACTIVE | FUNDED | SEASON_COMPLETE | ARCHIVED | DISTRIBUTED` (nothing writes
`SEASON_COMPLETE` or `DISTRIBUTED` today; a stored SEASON_COMPLETE is continued
by the next donation only when no ACTIVE pool exists). One rotation funds every
goal the overflow fills in one transaction, at most 20
(`MAX_GOALS_FUNDED_PER_ROTATION`); the next credit continues past the cap.

## Merchant daily availability (behind `FEATURE_DAILY_AVAILABILITY`)

A shop sells two ways: offers made by hand (publish now, or save as a draft),
and daily Surprise Bags (`bag_listings`, Surprise Bag only) set up once with a
weekly plan. Spec: `.claude/work/merchant-daily-availability.md`.

- **Every ACTIVE shop has one default bag**, created by every write that makes a
  shop ACTIVE (`ensureDefaultBagListingSafely`) and by the release step
  `default-bag-listings`; the partial unique index
  `bag_listings_one_default_per_shop` settles races (E11000 is the losing
  writer's normal path). `activation-paths.spec.ts` fails on an unlisted writer.
- **Each day is a row** in `daily_availability` (listing + Tunis date). Its
  state comes from `dayPlan` (`availability/utils/day-plan.util.ts`,
  `DAY_STATES`), and what the shop may do from `dayRefusal`. Today's quantity
  beats the week; a published day never drops below what is booked or sold.
- **Asking mode: nothing is sold without a Yes.** The sweep (every minute,
  `DailyBagsSweepService`) sends the alert `PROMPT_LEAD_MINUTES` (20) before
  sale time. **Automatic mode:** a notice `NOTICE_LEAD_MINUTES` (15) before,
  then it publishes at sale time as the owner, through the same transaction as
  Publish, at most `DAILY_BAG_MAX_ATTEMPTS` (3) tries, the refusal kept on the
  day. Alerts are claimed (compare-and-set on `sentAt`) before they are sent: at
  most once, never twice.
- **Publishing goes through one gate** (`publish-gate.util.ts`). Its refusal
  codes are `PUBLISH_GATE_ERROR_CODES` in `packages/shared`, and the clients
  word each one.
- **`PAUSED` is an offer status set only by this feature** (a shop's own pause,
  or the owner hold: a shop whose owner's account is not ACTIVE takes no order
  and its offers pause with scope `owner` until the owner is ACTIVE again,
  booked orders kept, `OwnerHoldService`); an administrator's cancel of a
  published offer still in its window stops the shop's publications for that
  day, and only an administrator lifts it.
- **An offer lists what it holds** (`items`, ids from `OFFER_ITEM_IDS` plus
  named `other` items); its `categories` follow from the items
  (`categoriesOfItems`). A shop's type only orders the suggestions; it never
  refuses an item.
