---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all (backend PR); pnpm --filter
  @foodwaste/web type-check + check:design, pnpm --filter @foodwaste/mobile test
  (clients PR)
---

# Dynamic pricing

> Owner idea of 2026-11-30, moved out of the former
> `daily-bags-and-dynamic-pricing.md` when the owner scoped the daily work to
> `merchant-daily-availability.md`. Applies to the bag listings that work
> introduced. Authorized 2026-12-06 (see Decisions).

## Intent

Optionally, the price of a Surprise Bag that is not selling steps down towards
closing, inside a range the merchant chose. Customers see only the current
price.

## Verified facts (read 2026-11-30)

| #   | Fact                                                                                     | Source                                                                          |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| V6  | An order copies the offer's current price when it is placed.                             | `orders/order.service.ts:2616-2627`                                             |
| V7  | `update` re-runs the pricing check and invalidates every discovery list.                 | `offers.service.ts:2149-2151`, `:2218-2226`, `invalidateDiscoveryCaches` `:548` |
| V8  | `OfferGateway.notifyPriceDrop` exists but nothing calls it; English-only, with an emoji. | `websocket/gateways/offer.gateway.ts:180-206`                                   |
| V9  | The notification engine's catalogue holds one message type, `favoriteBackMessage`.       | `notifications/engine/messages/message-catalogue.ts:11`                         |
| V11 | Merchant pricing stats read offer prices.                                                | `getMerchantPricingStats`, `offers.service.ts:4411` (body not read)             |

### Re-checked 2026-12-06 against `596449cf`

| #   | Fact now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Source                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| V6  | Holds, moved. An order copies `offer.pricing.discountedPrice` into `unitPrice` / `totalPrice` when it is placed; no client-quoted price is sent.                                                                                                                                                                                                                                                                                                                                                                  | `orders/order.service.ts:2562-2577`                                                          |
| V7  | Holds, moved. `update` re-runs `validatedOfferPricing` (`:2693`) and purges every discovery list after a non-status edit (`:2770-2774`); `invalidateDiscoveryCaches` is `:832`. A merchant may PATCH a listing offer's price while nobody holds a reservation (`assertMayUpdate`, `OFFER_HAS_RESERVATIONS`).                                                                                                                                                                                                      | `offers/offers.service.ts`                                                                   |
| V8  | Holds, wider than written. `notifyPriceDrop` is `:180-206`, and no class injects `OfferGateway` at all: it is only provided and exported (`websocket.module.ts:48,50`). No client listens for `offer:price_drop`. There is no "offer update pushed" path to reuse.                                                                                                                                                                                                                                                | `websocket/gateways/offer.gateway.ts`                                                        |
| V9  | Holds, with a catch. The catalogue holds only `favoriteBackMessage` (`message-catalogue.ts:11`), and the engine **does not read the catalogue**: `plan`, `check` and `dispatch` call the favourite-back loader, recipient check, composer and deep link directly (`notification-engine.service.ts:61-75, 231-234, 437-532, 617`). A second type needs the engine to choose by `row.type`. The send key is (type, user, offer, Tunis day) (`sendKeyOf`), so one person gets a type at most once per offer per day. | `notifications/engine/`                                                                      |
| V11 | Holds, moved. `getMerchantPricingStats` is `offers.service.ts:5794`; it averages `pricing.discountedPrice` over offers (`:5819`, `:5846`, comment "price is fixed at creation"). The zone comparison `aggregateZoneStats` does too (`:6014`).                                                                                                                                                                                                                                                                     | `offers/offers.service.ts`                                                                   |
| V12 | A day's offer is built from the listing's price at publish (`listingDayOffer`), with `availableFrom` = publish time and `availableUntil` = pickup end.                                                                                                                                                                                                                                                                                                                                                            | `availability/daily-bags.service.ts:660-678`, `offers.service.ts:1190-1230`                  |
| V13 | "Bags added later" = `setListingOfferTotal` raising the day offer's `totalQuantity`; the price lives on the offer, so added bags already sell at the current price.                                                                                                                                                                                                                                                                                                                                               | `offers.service.ts:1250-1290`                                                                |
| V14 | Other readers of `pricing.discountedPrice` an offer that moves would mislead: admin `getStats` revenue (`soldQuantity x discountedPrice`, `admin/services/offer-management.service.ts:327`). Suggestions and shortcuts read hand-made offers only (`listingId: null`: `bag-suggestions.service.ts:94`, `offer-shortcuts.util.ts:185`), so are not affected. Sort, price filters, cards and orders should read the current price, and do.                                                                          | as cited                                                                                     |
| V15 | The favourite-back consent covers "a heads-up when saved **offers** are back" (mobile `favoriteBack.sheet.title`); a shop favourite is `FavoriteType.ESTABLISHMENT`.                                                                                                                                                                                                                                                                                                                                              | `notifications/consent/favorite-back-consent.ts`, `favorites/schemas/favorite.schema.ts:4-8` |
| V16 | The cron slots `35 * * * * *` (daily bags) and `10 4-59/5 * * * *` (engine sweep) are taken.                                                                                                                                                                                                                                                                                                                                                                                                                      | `common/constants/cron-schedule.constant.ts:65,78`                                           |

## Design

- **The merchant sets** a starting discount (40 % or more) and a deepest
  discount (90 % at most; suggested 70 %), per bag listing, off by default.
- **Five price levels**, evenly spaced, each through the existing pricing check.
- **Steps down** at each fifth of the sales window **only if bookings are behind
  pace** (booked < total x elapsed share). Never rises within a day.
- **One pure function** in `packages/shared` computes the level; the server
  sweep and the merchant preview both use it.
- **Applying a level:** pricing check, a write guarded on the current level,
  discovery caches invalidated (V7), offer update pushed, one "price dropped"
  notice to users who favourited the store through the notification engine (V9).
  V8 removed.
- **Orders keep their price** (V6). Bags added later take the current level.

## Plan (2026-12-06)

1. **Shared** `packages/shared/src/pricing/dynamic-pricing.ts`:
   `dynamicPriceLevels(original, start, deepestDiscount)` -> 5 prices, each a
   multiple of 100 millimes, half up, clamped into 40-90 % off, never above the
   level before;
   `dynamicPricingStep({ level, checkpoint, from, until, now, total, booked })`
   -> the next `{ checkpoint, level }` or null. Checkpoints at 1/5 .. 4/5 of
   [availableFrom, availableUntil]; at most one step per checkpoint, and only if
   `booked < total x share`.
2. **Listing** `dynamicPricing { enabled (false), deepestDiscount (70) }`,
   validated 40-90 and not below the start discount. **Offer**
   `dynamicPricing { startPrice, levels, level, checkpoint, noticeDate, stoppedAt }`,
   copied at publish when the listing has it on.
3. **Sweep** `DynamicPricingSweepTask` (own cron slot + `CronLockName`), reads
   active listing offers with `dynamicPricing` and not stopped; writes the next
   level guarded on `{ level, checkpoint, pricing.discountedPrice }`; purges
   discovery caches once per run that changed a price. A manual price edit on
   the offer sets `stoppedAt` (the merchant's word wins).
4. **Engine** chooses by `row.type` (a handler per message: offer check,
   recipient check, composer, deep link). New type `price_reduced`: route,
   catalogue, default copy en / fr / ar, engine type switch. The first drop of
   the day claims `noticeDate` on the offer and plans one send per shop
   favourite (consumer, ACTIVE, consent, no open order on the offer).
   `OfferGateway.notifyPriceDrop` removed.
5. **Stats** `getMerchantPricingStats` and `aggregateZoneStats` read what each
   order paid; admin `getStats` revenue too (V14).
6. **Web** merchant toggle + 5-level preview in the Design F window; "Price
   reduced" label on web and mobile cards from a server field (`priceReduced`),
   checked in fr and ar.
7. Gates, then the four lenses once; one PR, owner approves push / merge.

## Tasks & Acceptance

- [x] **Shared level function.** Accept: unit table over boundaries; every level
      a multiple of 50 millimes and 40-90 % off; never rises. (`a0ab8d81`,
      `packages/shared/src/utils/dynamic-pricing.ts`, 60 tests.)
- [x] **Backend.** Accept, on real MongoDB, failing first: the price never
      rises; a bag on pace keeps its price; every level 40-90 % and a multiple
      of 50 millimes; an order placed before a drop keeps its price; a bag added
      later takes the current level; two sweeps never step twice; the notice is
      sent once per offer per day. (`dynamic-pricing.integration`,
      `dynamic-pricing-notice.integration`, `price-reduced.integration`; each
      guard mutation-checked by hand.)
- [x] **Stats** read paid prices. Accept: a bag sold at 6.000 then dropped to
      4.000 averages what orders paid. (`pricing-paid-price.integration`.)
- [x] **Clients.** Merchant toggle and preview (web, Design F, no sideways
      scroll); "Price reduced" on offer cards (web, mobile; mobile ships with
      the next AAB), checked in fr and ar. (Web fits 1280x650 in en / fr / ar,
      on and off, measured; no sideways scroll at 390-1280.)
- [x] **Card field.** `priceReduced` on every offer card the API sends (lists,
      search, map, favourites); `price-reduced-projection.spec.ts` fails on a
      card pipeline that projects `pricing` without the start price.
- [x] **Follow shop (mobile).** A "Follow shop" toggle on the map's shop sheet
      and on the offer screen beside the favourite heart. Accept: follows and
      unfollows through the existing favourites API (`ESTABLISHMENT`),
      signed-out and offline behave as the offer heart does, a successful follow
      offers the consent sheet under the offer-save rules (once / not-now /
      granted), en / fr / ar and RTL, tests red first.

## Decisions

### 2026-11-30 (owner)

- **Drops by time and only when bags are not selling.** Rejected: time only
  (customers learn to wait for the lowest price).
- **Customers see only the current price** and a drop notice. Rejected: showing
  the schedule.
- **The 40-90 % rule applies to every level.**
- **Reference:** the market leader's Dynamic Pricing appendix, pasted by the
  owner (their help centre refuses automated reads): optional toggle; 40-75 %
  off the bag value; five levels; starting price from how many bags usually
  sell; continuous adjustment; bags added later take the current level; fee is a
  fixed percentage of the consumer price. Ours: the merchant sets the range; v1
  has no history-based starting price.
- **Deferred** until `merchant-daily-availability.md` is done (owner
  requirements doc, same day).

### 2026-12-06 (owner)

- **Authorized.** `merchant-daily-availability.md` is `done`; this work starts
  now. Replaces "Deferred" and "Not authorized" above.
- **Discount range.** The deepest discount suggested by default is 70 %. The
  merchant can choose anywhere from 40 % to 90 %. The feature is off by default
  for each bag listing. (Closes open question 1.)
- **Rounding.** Every price level rounds to the nearest 100 millimes, half up
  (2.440 -> 2.400, 2.450 -> 2.500, 1.460 -> 1.500). After rounding, a level must
  still be between 40 % and 90 % off; it is clamped if not. Replaces open
  question 2 (10 millimes).
- **"Price dropped" notice** to users who favourited the store: at most once per
  offer per day, through the notification engine, in en / fr / ar. The unused
  `OfferGateway.notifyPriceDrop` (V8) is removed. (Closes open question 3.)
- **Scope of v1:** backend, web and mobile.
- **A price that depends on sales history** (open question 4): v2, not now.
- **The offer card never shows a third price.** It keeps the two it has today
  (the original price struck through, and the current price); only the current
  price changes.
- **Card label: "Price reduced"** (owner's wording, not "Price dropped"), shown
  only while the current price is below the day's starting price. Never a
  permanent "Dynamic price" label. Rejected: no label (a drop nobody sees sells
  nothing). (Closes open question 6.)
- **Pricing stats read what each order paid** (V11), in this PR, weighted by
  quantity. Rejected: the day's starting price (shows the asking price, not what
  customers paid); leaving it (dynamic offers would pull suggested prices down).
  (Closes open question 5.)
- **One consent, widened** (V15): the favourite-back consent is reworded in en /
  fr / ar to cover saved offers and shops, back or price reduced, under a new
  text version; the notice goes only to people who granted it. Rejected: a
  separate consent with its own switch and prompt (one more prompt, much more
  mobile work; no real users yet agreed to the old wording).
- **Level 0 is the merchant's own price, exactly.** Levels 1-4 round to 100
  millimes half up and never sit above the level before. Rejected: rounding
  level 0 (could raise the merchant's chosen price, 4.250 -> 4.300).
- **Admin control in v1:** an engine type switch `price_reduced.enabled` and
  default copy in en / fr / ar. The admin copy editor is v2.

### 2026-12-06, later (owner) - rounding reversed

- **Levels 1-4 round UP to the next 50 millimes** (4.210 -> 4.250, 4.240 ->
  4.250, 4.260 -> 4.300; a price already on 50 stays). **Replaces** the earlier
  "nearest 100 millimes, half up" of the same day. Level 0 stays the merchant's
  own price.
- All money in integer millimes; prices kept to three decimals in TND. The
  discount shown is computed from the final rounded price.
- **Constraints enforced explicitly, never silently.** The bounds are the bag's
  start discount (level 0, itself 40 % or more) and the merchant's deepest
  discount (90 % at most). Rounding up cannot pass the deepest discount. If
  rounding up would put a level above the level before, the level is **held** at
  the previous price (marked `held`), never rounded down. A setup the rule
  cannot honour (deepest not deeper than the start, or outside 40-90 %) is
  refused with a reason, never clamped.
- **The range (owner, same day):** each day starts at the bag's own price (40 %
  off or more) and goes down to 70 % off by default; going deeper (80 %, 90 %)
  is only the merchant's choice. Rejected: every bag starting at exactly 40 %
  off (would raise a bag the merchant priced deeper).

### 2026-12-07 (implementation)

- **The sweep runs every 5 minutes** (`15 2-59/5 * * * *`): no every-minute slot
  is free in `cron-schedule.constant.ts`, and a fifth of the shortest real
  window is still many minutes. Rejected: sharing a slot (the CPU-burst rule).
- **A price set by hand stops the sweep for that offer** (`stoppedAt`), for the
  rest of its day. Rejected: re-basing the levels on the new price (the merchant
  just chose a price; moving it again would overrule them).
- **The write is compare-and-set on what was read** (level, checkpoint, price,
  status, not stopped); the checkpoint orders the writes, so a slow sweep can
  never move a bag back nor step twice.
- **The notice day is claimed on the offer before planning**
  (`dynamicPricing.noticeDate`), so at most once per offer per day even across
  overlapping sweeps; a planning failure loses that day's notice rather than
  risking two, as the daily-bag alerts do.
- **Paid price is read per offer by one `$lookup`** (orders of the shop in the
  offer's window, paid statuses), only for offers with dynamic pricing: a
  fixed-price offer's lookup key is null and reads no orders.
- **`priceReduced` is computed by the server**, not by each client, from
  `isBelowDayStart` in `packages/shared` (whole millimes), the same comparison
  the notice's offer check uses. Rejected: sending `startPrice` to the clients
  (three places to drift).
- **The push prints prices with 2 decimals** (`formatOfferPrice`, as the offer
  screen does). No precision is lost: the notice only follows a drop to levels
  1-4, which are whole multiples of 50 millimes.
- **Orders are attributed to the latest engine push of either type**, not only
  favourite-back (owner ruling R2 extended to the new message, not changed).

### 2026-12-07 (clients)

- **Web shows "Price reduced" on the merchant's own offer card**: the web app
  has no consumer offer card (only the admin and merchant lists). Mobile shows
  it on every consumer card, on the photo under "items left", so card heights
  stay equal. Rejected: beside the price (overflows a narrow card).
- **The web form refuses on Save while the switch is on** with the rule's own
  words (the preview shows the same); the server refusal stays the last word.
- **Deepest discount picked with the same 40-90 chips** as the bag discount; a
  stored value no chip gives stays as stored. Rejected: a 51-value select.

### 2026-12-07 (review fixes)

Lenses 1 (edge cases) and 4 (verification gaps) ran; lenses 2 (deletions) and 3
(claims) were cut off by the usage limit and still have to run.

- **The sweep stops only on a real price change or a moved window.** A form that
  echoes the prices back, or edits the name, keeps it going; moving the pickup
  window stops it (its fifths belong to the old window). Before, any request
  carrying `pricing` stopped it.
- **The web edit dialog sends prices only once the merchant touches one.** Its
  discount is snapped to fixed options, so any save re-priced an offer sitting
  on a dynamic level (5.000 of 20.000 became 6.000) and stopped the sweep.
- **A drop is judged on the price, not the level**: a held level is no drop, so
  it never claims the day's notice ahead of a real one.
- **`noticed` counts only notices that planned someone.**
- **"Price reduced" only while the offer is on sale (ACTIVE) and not stopped by
  a hand-set price**; the projection carries `status` and `stoppedAt`.
- **"Paid" is every order not ended** (`ENDED_ORDER_STATUSES`, moved to
  `packages/shared` and read by the open-orders list too), so offers no longer
  imports from orders (module boundary rule).
- **Left as designed, with the reason:** an open order (PENDING_PAYMENT
  included) counts in the paid price because its unit price is fixed at creation
  (V6); a paused offer resumes judged on its whole window (rare, documented step
  rule); malformed `levels` or a level the offer rule later refuses are
  unreachable by construction (written by `dayDynamicPricing`, checked at
  publish) and only skip that offer.

### 2026-12-07 (claims review)

Lens 3 falsified seven claims; each fixed in the code or in the claim:

- **The push now agrees with the card on a price set by hand**: the notice's
  offer check treats a stopped offer as not reduced (`startPriceOf`), so a drop
  planned before the shop set a price is skipped `price_not_reduced`. This also
  keeps the push's 2-decimal price exact (levels 1-4 only).
- **The discovery caches are purged only when the price moved**, as claimed; a
  held level moved the level and purged them anyway.
- **The step write holds the stock it was judged on** (total, reserved, sold): a
  booking or bags added between the read and the write fail it, and the next run
  judges again. Before, only level, price and fifth were held.
- Comments corrected: the preview and the sweep share `dynamicPriceLevels` (not
  both functions); the sweep reads every five minutes; level 0 is the merchant's
  price to the millime.

### 2026-12-07 (owner) - follow a shop

- **Add a "Follow shop" control** (closes open question 7): on the shop sheet
  opened from the map, and on the offer screen beside the favourite button.
  Following a shop is what makes someone a shop fan for the "Price reduced"
  notice. Wording "Follow shop" / "Following" (owner offered "Save shop" or
  "Follow shop"; "follow" says news will come). Mobile only: web has no customer
  screens.
- **Push approved** by the owner the same day.

### 2026-12-07 (deletion check)

- **Prices sent back unchanged are not written** (`OffersService.update`). The
  old rule (any `pricing` in an edit stops the sweep) also meant an edit's price
  could never undo a step. Once an echo stopped nothing, an edit that read the
  offer before a step and wrote after it put the old price back under the new
  level. The write still does not hold the price; it just no longer carries an
  unchanged one. Rejected: holding `pricing.discountedPrice` in the edit's
  filter (a merchant's save would then fail on a step they never saw). Left as
  is: a form that sends a stale price read before a step is a hand-set price and
  stops the sweep; the web form sends prices only once touched.
- **Paid price names the statuses it counts** (`PAID_ORDER_STATUSES` in
  `packages/shared`, every status not ended), instead of "not ended": an order
  with no status or an unknown one counts as unpaid, as the old allow-list did.

### 2026-12-07 (owner) - "Price reduced" on the offer screen

- **`GET /offers/:id` sends `priceReduced`** (`OffersService.findById`, the
  cards' `isPriceReduced`), and the mobile offer screen shows the card's label
  in the price row (DESIGN.md 13.4), so someone the notice brings to the bag
  sees why. Rejected: the client working it out from `dynamicPricing` (a second
  copy of the rule). The shared `Offer` type carries it as optional: the PATCH
  answers still send the bare document.

### 2026-12-07 - merged

- PR #223 merged to master as `6f6994b8` after a green CI run (16 checks).
  Status done.

## Open questions

1. ~~Default deepest discount~~ - decided 2026-12-06 (70 %).
2. ~~Price step for levels~~ - decided 2026-12-06 (50 millimes, rounded up;
   reversed from 100 half up the same day).
3. ~~Drop notices~~ - decided 2026-12-06 (once per offer per day).
4. ~~A starting price that varies by history~~ - decided 2026-12-06 (v2).
5. ~~Pricing stats~~ - decided 2026-12-06 (read what each order paid).
6. ~~Card label~~ - decided 2026-12-06 ("Price reduced" while below start).
7. ~~No app can save a shop~~ - decided 2026-12-07 (Follow shop, mobile). Was:
   **BLOCKING (owner): no app can save a shop.** The "Price reduced" notice goes
   to people who saved the shop (`FavoriteType.ESTABLISHMENT`), but mobile
   writes only offer favourites (`useFavoriteToggle`) and web has no favourites.
   So today the notice reaches nobody; the card label and the price drops work.
   Needs: whether mobile gets a "save this shop" control, and where (shop sheet
   on the map, the shop line on the offer screen), as a DESIGN.md §20 decision.
   Rejected for now: sending it to people who saved an earlier day's offer of
   the bag (each day is a new offer; not what was agreed).
8. ~~Review gaps~~ - all written on 2026-12-07. Lens 4 had named: the sold-out
   average and admin average discount on paid prices; a pickup-ending and a
   cap-full case for the price-reduced planner; a bag listing created with
   dynamic pricing over HTTP; `priceReduced` on 19 card routes over HTTP
   (`offer-card-price-reduced.integration.spec.ts`, 11 cases, 12 mutants
   killed); the Tunis day at midnight, and a night notice held by quiet hours
   then dropped once the pickup is over (`dynamic-pricing-notice`); the two
   cached lists a step clears, on real Redis (`discovery-cache-race`: which
   lists, steps and refusals that clear nothing, slow read, slow and lost Redis;
   4 mutants killed). Lenses 2 and 3 ran the same day; their findings are fixed
   above.
9. ~~`GET /offers/:id` has no `priceReduced`~~ - decided 2026-12-07 (owner): the
   field and the label on the mobile offer screen.
