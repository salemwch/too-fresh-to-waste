---
status: done
spec: .claude/work/merchant-daily-availability.md
progress: .claude/work/merchant-daily-availability.progress.md
version:
  2 (2026-12-01, after the owner's implementation brief; v1 of the same day is
  superseded)
---

# Merchant availability: engineering plan v2

Decisions and their reasons live in the spec (Decisions, 2026-12-01). This file
is the work order: branches, tasks, interfaces, named tests. Tests first,
against real MongoDB (`test:db:local`) wherever persistence is involved.

## Branches (local only, never pushed)

| PR  | Branch                                 | Base         |
| --- | -------------------------------------- | ------------ |
| 0   | `chore/node-24.22.3`                   | master       |
| 1   | `feat/merchant-availability-backend`   | master       |
| 2a  | `chore/firebase-admin-14`              | master       |
| 2b  | `feat/merchant-browser-alerts`         | PR 1 + PR 2a |
| 3   | `feat/merchant-availability-dashboard` | PR 2b        |

## Shared interfaces

```ts
// packages/shared
enum OfferStatus { …, PAUSED = 'paused' }
const OFFER_CATEGORY_IDS = ['pizza','bakery','pasta','dessert','breakfast','lunch',
  'dinner','sandwich','salad','soup','sushi','burger'] as const;      // canonical, moved from mobile
type OfferCategoryId = (typeof OFFER_CATEGORY_IDS)[number];
interface OfferItemDefinition { id: string; shopTypes: readonly EstablishmentType[] | 'all';
  categories: readonly OfferCategoryId[] }
const OFFER_ITEMS: readonly OfferItemDefinition[];                     // + id 'other' (custom name)

// backend offer document
pause?: { scope: 'offer' | 'shop'; at: Date; by?: Types.ObjectId }    // last pause; read only when status is PAUSED
items?: { id: string; name?: string }[]                                 // name only for 'other'
listingId?: Types.ObjectId; availabilityDate?: string                   // daily bags

// backend establishment document
ordersPause?: { at: Date; by: Types.ObjectId }                          // merchant's shop pause
```

Error codes (en / fr / ar, user-facing): `OFFER_PAUSE_NOT_ALLOWED`,
`OFFER_NOT_PAUSED`, `SHOP_PAUSED`, `SHOP_NOT_PAUSED`, `OFFER_ITEM_NOT_ALLOWED`,
`DAILY_BAG_*` (listing not found, setup needed, value promise, not today, window
over, already published).

## PR 0: Node 24.22.3

- [x] Pins moved; `check:lockfile` green.
- [x] API image built on 24.22.3; native addons load in it.
- [x] `dependency-history.md` entry; commit.

## PR 1: backend

### T1 Offer pause (offer level)

Files: `packages/shared/src/enums/offer.enum.ts`;
`offers/utils/offer-status-machine.util.ts`; `offers/offers.service.ts`
(`MERCHANT_SETTABLE_STATUSES` unchanged, `assertMayChangeStatus`, `publishes`,
`updateExpiredOffers`, new `pauseOffer` / `resumeOffer`);
`offers/offers.controller.ts` (`PATCH /offers/:id/pause`, `/resume`, owner +
location manager); schema `pause`.

Spec `offers/__tests__/offer-pause.integration.spec.ts` (HTTP, replica set):

1. owner pauses ACTIVE and SOLD_OUT offers; manager of the shop too; manager of
   another shop 403; consumer 403; admin 403 on pause and on PATCH status/update
   with `paused`.
2. a paused offer keeps `reservedQuantity`; its booked order is cancelled,
   expires and is picked up as before, stock released or sold once.
3. new order on a paused offer refused; admin `reserve` refused.
4. resume: ACTIVE with bags left, SOLD_OUT without; no new `publishedAt`, no
   streak; refused past the window (judged), refused when the store is stopped
   or the shop paused; refused from any status but PAUSED.
5. expiry job ends a paused offer past its window (the `pause` record is kept as
   the last pause).
6. stock sync never moves a paused offer (cancellation on a paused, sold-out one
   leaves it PAUSED).

### T2 Shop pause

Files: establishment schema `ordersPause`; `establishments` service + controller
(`PATCH /establishments/:id/orders/pause`, `/resume`, owner + its manager);
`offers.service.ts` (`pauseShopOffers`, `resumeShopOffers`, publish refusal);
`order.service.ts` (refusal `SHOP_PAUSED` in the transaction).

Spec `establishments/__tests__/shop-pause.integration.spec.ts`:

1. pause: flag set, ACTIVE/SOLD_OUT offers → PAUSED scope `shop`; scope-`offer`
   ones, drafts, expired untouched; idempotent.
2. new orders refused (`SHOP_PAUSED`), existing orders untouched.
3. resume: scope-`shop` offers in window → ACTIVE / SOLD_OUT by stock;
   scope-`offer` stay PAUSED; past-window ones → EXPIRED; refused while the
   store is stopped (admin / trial).
4. publishing (PATCH status, reactivate, daily publish) refused while paused.
5. offer resume refused while the shop is paused.
6. race: shop pause and an order on its last bag at once → either the order
   exists and is kept, or it was refused; never a lost reservation.

### T3 Reservations

Files: `order.service.ts` (read + write filters), `offers.service.ts`
`confirmSale`. Specs:
`orders/__tests__/order-reservation-guards.integration.spec.ts`,
`offers/__tests__/offer-confirm-sale.integration.spec.ts`:

1. hidden (`isActive: false`) offer not orderable; ACTIVE one is.
2. pause between read and write cannot reserve (status guard on the write).
3. confirmSale works on SOLD_OUT (the reported bug, red first), PAUSED,
   SUSPENDED, EXPIRED; refused on DRAFT/CANCELLED and when reserved < q.
4. two confirmSale calls for the last reserved bag: one wins.

### T4 Bag listings and day records

Module `src/daily-availability/`: schemas, `bag-listings.service.ts` (CRUD,
`ensureDefaultBagListing`), `day-plan.util.ts` (pure), `daily-bags.service.ts`
(today, quantity, skip, unskip, publish, retry), controllers, DTOs;
`OffersService.publishFromListing` (extracted builder shared with `create()`).

Specs: `day-plan.util.spec.ts` (every state x mode x boundary);
`bag-listings.integration.spec.ts`; `daily-bags.integration.spec.ts` (acceptance
3, 4, 7-10, 13, 14, 16 of the spec; GET writes nothing).

### T5 Activation paths

`ensureDefaultBagListing` after each of the six activation writes; release step
`default-bag-listings`; `activation-paths.spec.ts` scans `src/` for writes of
`EstablishmentStatus.ACTIVE` and fails on an unlisted one. Spec
`default-bag-listing.integration.spec.ts`: each path creates one; repeat and
concurrent activations leave one; release step creates for active shops without
one, none twice, nothing while the flag is off.

### T6 Sweep and alerts

`daily-bags-sweep.task.ts` (one-minute slot, lock), alert sending (owner +
location managers, own language), triggers `DAILY_BAG_PUBLISH_PROMPT`,
`DAILY_BAG_AUTO_NOTICE`; push web options (`tag`, `requireInteraction`,
`vibrate`, absolute `link`), icon `/icon-192.png`. Specs: acceptance 1, 2, 5, 6,
15, 18; two sweeps at once send one alert.

### T7 Item taxonomy (backend)

`OFFER_ITEMS` validation on create and update (shop type), `categories` set from
items; canonical check for client `categories`. Spec
`offer-items.integration.spec.ts`: allowed item saved with its categories; an
item outside the shop type 400; `other` needs a name; an offer without items
unchanged; PATCH validated the same way.

### T8 Gate

Feature flag `FEATURE_DAILY_AVAILABILITY` (listing routes, sweep, release step);
OpenAPI regenerated; `domain.md` section; `registration-chains.md` rows;
`check:all`, related `test:db:local`, full `test:db:local` once,
`verify:indexes:strict`, `mutate:changed`; independent review (authorization,
concurrency, reservations).

## PR 2a: firebase-admin 14.5.1

Exact pin; adapt the classification spec to v14's error constructor; Android
regression: message shape for a token (channel, tag, sound, priority),
dead-token removal, transient retry; `pnpm audit`; dependency-history entry.

## PR 2b: Installation IDs and merchant order alerts

Backend: `installationIds` beside `deviceTokens`, register/remove route field
`idType`, send by `fid`, `installation-id-not-registered` removes it; trigger
`MERCHANT_NEW_ORDER` (tag `order:<id>`, link `/{locale}/merchant/orders/<id>`,
owner + managers, sent when preparable). Web: `firebase@13.4.0` exact,
`public/merchant-alerts-sw.js`, registration hook (`register`, `onRegistered`,
`onUnregistered`, `unregister` on sign-out), CSP hosts, route
`/merchant/orders/[orderId]`.

## PR 3: dashboard

Shop status card with Pause / Resume; Today's bags; Surprise Bags section; offer
Pause / Resume and PAUSED labels; item picker; Allow-alerts card; Surprise Bag
out of the create form; en / fr / ar.

## Closed (2026-12-06 audit)

Shipped in #218 (695a5106); the spec `merchant-daily-availability.md` is done.
