---
status: done
spec: .claude/work/merchant-daily-availability.md
plan: .claude/work/merchant-daily-availability.plan.md
updated: 2026-12-01
---

# Merchant daily availability: progress

Resume here in a fresh session. Every line says **verified** (read in code or
docs), **implemented** (code written), **tested** (a command ran and its result
was read) or **pending**. Nothing is reported done on generated code alone.

## Authorization (owner, 2026-12-01, pasted instructions)

- Local code, specs, tests: authorized. No push, no remote PR, no deploy, no
  production data, no destructive git, no global Node or system software change
  without asking.
- PR order: PR 0 Node; PR 1 backend (daily availability, offer lifecycle,
  inventory, activation); PR 2 Firebase registration + browser notifications
  (the firebase-admin major upgrade isolated first); PR 3 merchant dashboard.
- One primary agent implements; subagents only for read-only investigation and
  reviews; an independent review of each PR before it is called ready.
- Commits as salemwch, no co-author trailer (owner rule, memory).

## Environment (verified 2026-12-01)

| Item           | State                                                                                  |
| -------------- | -------------------------------------------------------------------------------------- |
| Docker Desktop | running; `foodwaste-mongodb` and `foodwaste-redis` healthy, so `test:db:local` can run |
| Local Node     | 24.22.1 (left as is: owner did not approve a global change)                            |
| pnpm           | 10.17.0 (`packageManager`)                                                             |

## PR 0: Node runtime alignment (branch `chore/node-24.22.3`)

| Requirement                             | State       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pick the version from the official list | verified    | nodejs.org/dist/index.json: 24.23.0 (2026-11-30, not security, npm 11.21.3); **24.22.3** (2026-11-10, security, npm 11.19.1, same V8 13.6 and ABI 137 as 24.22.2). Chosen: 24.22.3 (security, same toolchain); 24.23.0 is one day old and changes npm.                                                                                                                                                                                                                  |
| Image exists                            | verified    | `docker buildx imagetools inspect node:24.22.3-alpine`: index digest `sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5`                                                                                                                                                                                                                                                                                                                          |
| Pins moved                              | implemented | `.nvmrc`, `.github/workflows/ci.yml:40`, `apps/food-waste-backend/Dockerfile:37,73,143`, `CLAUDE.md:21`. `engines` stays `24.x` (root and 3 apps). Render runs the Dockerfile (`render.yaml` `runtime: docker`); Vercel takes the major from `engines` (no patch pin possible there).                                                                                                                                                                                   |
| Pin agreement check                     | tested      | `pnpm check:lockfile`: "Node 24.22.3 in .nvmrc and all 4 pins"                                                                                                                                                                                                                                                                                                                                                                                                          |
| API image builds on 24.22.3             | tested      | Build 3, from a directory holding `git archive 260b97ca` (so `.dockerignore` applies): `docker build exit=0`. In the image: `node --version` v24.22.3, `require('argon2')` loads, `@mongodb-js/zstd` compress then decompress returns the same bytes. Builds 1 and 2 failed for local reasons: a 30-min timeout, then a stdin `tar` context that skips `.dockerignore` (it pulled the web app in, hence the `@hookform/resolvers` lockfile key). Not a lockfile defect. |
| dependency-history entry                | implemented | `docs/decisions/dependency-history.md`, "Node 24.22.3, the security release after 24.22.2", plus the build result (`54e69528`)                                                                                                                                                                                                                                                                                                                                          |
| Commit                                  | implemented | `260b97ca` + `54e69528` on `chore/node-24.22.3` (author salemwch, no trailer, hooks ran)                                                                                                                                                                                                                                                                                                                                                                                |
| Independent review                      | tested      | read-only reviewer: no missed enforced pin. Stale prose mentions, not enforced, left as they are (pre-existing): `apps/mobile/md-file/CLAUDE.md:12` (24.11.1), `apps/web/tests/visual/README.md:249`, `apps/food-waste-backend/src/health/health.md:455`                                                                                                                                                                                                                |

**PR 0: ready** (local branch only).

## Firebase facts (verified 2026-12-01, from the published packages)

- Web SDK `firebase@13.4.0` ships `@firebase/messaging@0.13.3`: `register`,
  `onRegistered`, `onUnregistered`, `unregister` are `@public`; `getToken` and
  `deleteToken` are `@deprecated` (since 0.13.0, 2026-05-28).
- Sending to an Installation ID (`fid`) needs firebase-admin **14.1.0+**
  (release notes v14.1.0: "Enable `fid` and deprecate `token` for Send API").
  Installed: 13.10.0 (`^13.10.0`, not an exact pin). Latest: 14.5.1
  (2026-11-12).
- v14.0.0 breaking changes: Instance ID removed, legacy namespace removed,
  legacy messaging types dropped, error handling reworked, Node 18/20 dropped.
  Our backend uses only the modular imports (`firebase-admin/app`,
  `firebase-admin/messaging`). In v14 `FirebaseMessagingError.code` is still
  `messaging/<code>` (own property); new code `installation-id-not-registered`
  for dead FIDs. `token` sending stays supported (deprecated), so Android keeps
  its FCM tokens.

## Requirements tracker

Filled per stage; see the sections above for PR 0.

| #   | Requirement (owner 2026-12-01)                                                                                             | State                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2  | Shop availability vs offer availability, every transition enforced by the backend                                          | tested: offer pause (T1, `68e5b2cc`), shop pause (T2, `0e9cf9ea`)                                                                                                                 |
| R3  | Reservations and stock: atomic, no oversell, confirm reserved stock after sold out, pause/stop never touch existing orders | tested: confirm after sold out and in every holding status, last-bag confirm race, pause-vs-order race, hidden offer not orderable (T2, T3)                                       |
| R4  | Every shop activation path initializes the default bag once                                                                | verified: six activation writes (spec Decisions); PR 1 T5 pending                                                                                                                 |
| R5  | Item taxonomy on canonical category IDs                                                                                    | verified input: canonical IDs = the 12 mobile search values (`apps/mobile/src/features/search/constants/filterOptions.ts:67-80`), filtered exactly by `offers.service.ts:994-995` |
| R6  | Browser notifications: unique tag per order, click opens the authorized order, valid icons, permission UX, cleanup         | pending                                                                                                                                                                           |
| R7  | Firebase: FID for web, tokens for Android, one notification service                                                        | facts verified (above); implementation pending                                                                                                                                    |
| R8  | Merchant dashboard                                                                                                         | pending                                                                                                                                                                           |
| R9  | Node                                                                                                                       | PR 0 ready (image built and checked)                                                                                                                                              |
| R10 | Durable docs                                                                                                               | pending                                                                                                                                                                           |

## PR 1 state (branch `feat/merchant-availability-backend`, from master)

### T1 offer pause: tested, committed `68e5b2cc`

- `OfferStatus.PAUSED`; `Offer.pause {scope offer|shop, at, by}` is the **last**
  pause, written on every entry into PAUSED and never cleared
  (`withComebackStamp` wraps updates in `$set`); readers check
  `status === PAUSED`. The plan's "present iff PAUSED" is superseded by this.
- `PATCH /offers/:id/pause`, `/resume`: merchant owner or the shop's location
  manager (`@Roles` + `assertShopStaff`); admin, moderator, consumer 403
  `FORBIDDEN`; another shop 403 `OFFER_NOT_YOURS`.
- Pause: ACTIVE or SOLD_OUT in window, guarded write on the judged status.
  Resume: PAUSED in window, shop allowed a live offer (`assertCanPublish`),
  pipeline update to ACTIVE or SOLD_OUT by committed bags; no `publishedAt`, no
  streak, `isActive` kept.
- No status change can set PAUSED, for anyone (an edit sending `paused` back on
  a paused offer is a no-op). PAUSED -> ACTIVE/SOLD_OUT only through resume
  (`OFFER_PAUSED`).
- Expiry job: paused past window -> EXPIRED, or SOLD_OUT when every bag was
  committed.
- Mobile `NOT_ORDERABLE` has PAUSED. Web merchant UI (`offer-card.tsx:79`
  `isInactive`) does not know `paused` yet: PR 3. Nothing creates a paused offer
  until a UI sends the route.

Tests (all executed, results read):

| Command                                                                              | Result                           |
| ------------------------------------------------------------------------------------ | -------------------------------- |
| `test:db:local src/offers/__tests__/offer-pause.integration.spec.ts` before the code | 34 failed, 10 passed (red)       |
| same, after                                                                          | 44/44                            |
| pause + `orders/__tests__/offer-comeback-stamp.integration.spec.ts`                  | 56/56                            |
| `jest src/offers/utils/__tests__ src/common/errors/__tests__`                        | 469/469                          |
| `test:db:local` lifecycle + write-authorization + offer-counts-integrity             | 346/346                          |
| `jest api-property-types` / `offers-openapi-params`                                  | 3/3, 2/2 (after `pnpm generate`) |
| mobile `jest offerStock`                                                             | 21/21                            |
| backend `check:ts`, mobile + web `type-check`                                        | exit 0                           |
| pre-commit (eslint, prettier, related jest)                                          | passed on `68e5b2cc`             |

### T2 shop pause: tested (commit below)

- `Establishment.ordersPause {at, by}`; `PATCH /establishments/:id/orders/pause`
  and `/resume` in the new `AvailabilityModule` (`src/availability/`), owner or
  the shop's location manager only (`assertShopStaff`, now shared in
  `establishments/utils/shop-staff.util.ts`, + `assertCanManage(..., 'point')`).
- One transaction each: the flag (compare-and-set) and the shop's offers
  (`OffersService.pauseShopOffers` / `resumeShopOffers`); caches purged after
  the commit (discovery lists, the shop's detail read).
- Pause: ACTIVE/SOLD_OUT in window -> PAUSED scope `shop`; offers paused by
  themselves, drafts, ended, suspended, past window, other shops untouched.
- Resume: refused unless paused (`SHOP_NOT_PAUSED`) and allowed to trade
  (`assertApprovedAndTrading`, read in the transaction); scope-`shop` offers in
  window -> ACTIVE / SOLD_OUT by stock; scope-`offer` stay; past window left to
  the expiry job.
- While paused: every publish path refuses `SHOP_PAUSED` (`assertCanPublish` ->
  `assertShopNotPaused`; admin branch of `publishGate`; offer resume); order
  creation refuses `STORE_NOT_TRADING` in its transaction (`order.service.ts`,
  after the stop check). A store stop leaves PAUSED offers PAUSED (spec
  Decisions, "while implementing PR 1 T1 and T2").
- OpenAPI: two routes, `ShopPauseStateDto`, `ShopOrdersPauseDto` (+117 json,
  +141 generated types, only these). `GET /establishments/:id` documents no
  body, so the web's hand-written establishment type needs `ordersPause` in PR 3
  (registration chain with no automated proof).

Tests (all executed, results read):

| Command                                                                                                                                                                                                                                  | Result                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `test:db:local src/availability/__tests__/shop-pause.integration.spec.ts`, stub service                                                                                                                                                  | 31 failed, 7 passed (red; the 7 are role refusals, the draft edit and the store-stop case, which already held) |
| same, implemented                                                                                                                                                                                                                        | 38/38                                                                                                          |
| mutation: order refusal removed; `'pause.scope': 'shop'` filter removed                                                                                                                                                                  | 3 failed (both caught), restored                                                                               |
| `jest --findRelatedTests` (14 changed files)                                                                                                                                                                                             | 149 suites, 2704 passed, 7 skipped (existing skips)                                                            |
| `test:db:local` store-stop, documents x2, write-oracle, offer pause/lifecycle/write-authorization, online-payment-guard, order-created-event, order-idempotency, comeback-stamp, offer-counts-integrity, order-handover-code, shop-pause | 14 suites, 881/881                                                                                             |
| `jest` api-property-types, offers-openapi-params, offers utils, errors                                                                                                                                                                   | 11 suites, 474/474                                                                                             |
| backend `check:ts`; web and mobile `type-check`                                                                                                                                                                                          | exit 0                                                                                                         |
| eslint + prettier on changed files                                                                                                                                                                                                       | clean                                                                                                          |

### T2 commit

`0e9cf9ea` (hooks ran: eslint, prettier, related jest). Work files `d4a404bb`.

### T3 reservations: tested (commit below)

- `confirmSale` (`offers.service.ts`): `status: {$in: HOLDS_RESERVATIONS}`, no
  `isActive`; `HOLDS_RESERVATIONS` in `offer-status-machine.util.ts`, typed over
  every status.
- `findActiveOffersForOrder` (`order.service.ts`): `isActive: true`.
- No guard on the reservation write (spec Decisions, T3): unreachable inside the
  transaction.
- `orderable.util.ts` header no longer claims order creation skips `isActive`.

| Command                                                                                                                                                                           | Result                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test:db:local` new `offers/__tests__/offer-confirm-sale.integration.spec.ts` + `orders/__tests__/orderable-order-parity` (assertion now exact, PAUSED row added), before the fix | 8 failed, 24 passed (the reported case, SOLD_OUT, PAUSED, SUSPENDED, EXPIRED, hidden, last-bag race, parity "hidden")                                                        |
| same, after                                                                                                                                                                       | 32/32                                                                                                                                                                        |
| 18 DB suites placing orders or confirming sales                                                                                                                                   | first 40 failed in 3 suites: fixtures inserted offers without `isActive`; fixtures fixed (the schema default), then 45/45 in those 3; the other 15 suites passed (918 tests) |
| `jest --findRelatedTests` (4 source files)                                                                                                                                        | 56 suites, 1200 passed, 7 skipped                                                                                                                                            |
| backend `check:ts`, eslint, prettier                                                                                                                                              | clean                                                                                                                                                                        |

T3 committed `34c95a98`.

### T4a foundations: tested, committed `99e94232`

- Offer `listingId` (ref `BagListing`) + `availabilityDate` (`YYYY-MM-DD`);
  unique partial index `offers_listing_day`.
- Both shortcut queries exclude listing-made offers (`MADE_BY_HAND`, C12).
- `reactivateOffer` refuses a listing-made offer, `OFFER_FROM_DAILY_BAG` (400,
  en/fr/ar), after the ownership check (C18).
- `FeatureFlag.DAILY_AVAILABILITY` (`FEATURE_DAILY_AVAILABILITY`), not read yet.
- Shared `OFFER_CATEGORY_IDS` / `OfferCategoryId`; mobile `CATEGORY_OPTIONS`
  derived from it.

| Command                                                                                 | Result                                                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `test:db:local` shortcuts + lifecycle specs, new tests, before the fix                  | 4 failed (both lists; reactivation from SOLD_OUT, EXPIRED, CANCELLED), 3 guard tests passed |
| same, whole two specs, after                                                            | 143/143                                                                                     |
| mutation: filter removed from the usual query, then from the yesterday query            | the bag test failed each time; file restored                                                |
| `pnpm build:deps`; mobile `type-check`; mobile related jest                             | exit 0; 4 suites, 31 passed                                                                 |
| backend `check:ts`, eslint, prettier on changed files                                   | clean                                                                                       |
| `db:migrate` then `verify:indexes:strict` on a throwaway local database (dropped after) | migrate exit 0; 85 schemas, 373 indexes, 0 missing, 0 mismatched, 0 extra                   |
| mobile `check:release-bundle`                                                           | PASS, 5.54 MB, 2551 modules                                                                 |

### T4b bag listings: tested, committed `6c151414`

- Refactor first (`8a7ec069`): `validatedOfferPricing`, `pickupMinutes` /
  `minutesOfDay`, `HH_MM` shared; the pricing rule's first tests.
- `BagListing` schema (`bag_listings`, revision, one default per shop),
  `missingSetup` / `saleBeforePickupEnds` (pure), `BagListingsService`,
  `BagListingsController`, DTOs; error codes `DAILY_BAGS_UNAVAILABLE`,
  `DAILY_BAG_NOT_FOUND`, `_SETUP_NEEDED`, `_VALUE_PROMISE`, `_SALE_TIME`,
  `_STATE_UNCHANGED`, `_CHANGED` (en/fr/ar).
- `EstablishmentsService.assertShopStaffOf` replaces the shop pause's private
  copy.

| Command                                                                                                        | Result                                                                                   |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `test:db:local` `bag-listings.integration.spec.ts`, first run                                                  | 31 failed: `create` answered `id: "undefined"` (the schema transform drops `_id`); fixed |
| same, after                                                                                                    | 77/77                                                                                    |
| mutation: compare-and-set filter, promise rule, sale-time check, feature switch, inactive kept, activate guard | each turned the spec red (3, 2, 1, 2, 1, 1 failed); file restored byte for byte          |
| unit: setup util, pricing, pickup-time                                                                         | 31/31 (with `minutesOfDay`)                                                              |
| `test:db:local` shop-pause, offer-update-lifecycle, offer-write-authorization                                  | 217/217                                                                                  |
| `jest --findRelatedTests` (11 files)                                                                           | 147 suites, 2670 passed, 7 skipped                                                       |
| OpenAPI: local API (DB `localhost`), merged, `spec:generate`                                                   | additions only (+549 / +475)                                                             |
| `db:migrate` + `verify:indexes:strict`, throwaway local DB (dropped)                                           | 91 schemas, 375 indexes, no drift                                                        |
| `build:deps`; web and mobile `type-check`; `api-property-types`                                                | exit 0; 3/3                                                                              |
| backend `check:ts`, eslint, prettier                                                                           | clean                                                                                    |

### T4b photo: tested, committed `4dac8d98`

- `PUT /bag-listings/:id/image` (multipart `image`, one file): refused before
  anything is uploaded (`assertMayEdit`: switch, bag, caller); stored through
  `SupabaseStorageService.uploadFiles` as an offer image (`offers` folder,
  `IMAGE_PRESETS.offer`, its type and size checks); `setImage` writes the URL
  and raises the revision. `AvailabilityModule` imports `CommonModule`.

| Command                                               | Result                                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------- |
| `test:db:local` bag-listings spec with 10 photo tests | 87/87                                                            |
| mutation: the before-upload check removed             | 3 photo tests failed (upload ran for a refused caller); restored |
| OpenAPI regenerated (local API)                       | additions only (+56 / +70)                                       |
| backend `tsc`, eslint, prettier                       | clean                                                            |
| web / mobile `type-check` after this regeneration     | not run here (additions only); runs at the T8 gate               |

### T4c-1 day records and publication: tested, committed `4d15802e`

- `DailyAvailability` (`daily_availability`, unique listing + day; today's
  quantity, `skipped`, `offerId`, last `failure`; no status copy). Pure
  `day-plan.util` (`shopMoment`, `pickupEndsAt`, `dayPlan`, `dayRefusal`).
  `DailyBagsService` + `DailyBagsController`:
  `GET /establishments/:id/bag-listings/today`, `PATCH /bag-listings/:id/today`
  (quantity), `/today/pause`, `/today/resume`, `POST /today/publish` (Yes,
  Publish and Retry are one route). `OffersService.publishFromListing` and
  `create` share one builder (`newOffer`). `BagListingsService.listForStaff` /
  `loadForStaff` hold the feature switch and staff check for both services;
  `setupRefusal` shared with `activate`. Codes `DAILY_BAG_SWITCHED_OFF`,
  `_PAUSED_TODAY`, `_WINDOW_OVER`, `_ALREADY_PUBLISHED` (en/fr/ar).
- Acceptance covered here: 3, 4, 7, 8, 9, 14, 16. Still open in PR 1: 13 (a
  quantity change after publication, T4c-2), 10 (technical failure retried 3
  times: with the sweep, T6), 1, 2, 5, 6, 15, 18 (T6), 11, 12, 17 (re-run at
  T8).

| Command                                                                                                                                                                              | Result                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| unit `day-plan.util.spec.ts`, first run                                                                                                                                              | red: module missing (written before the util)                                                         |
| same, after                                                                                                                                                                          | 65/65                                                                                                 |
| `test:db:local` `daily-bags.integration.spec.ts`, first run                                                                                                                          | 56/57: a fixture stored `name: null`, which the service never writes; fixture fixed                   |
| same, after (with the interleaving test below)                                                                                                                                       | 58/58                                                                                                 |
| mutations (9): re-judge in the transaction, failure recorded, failure cleared, today's quantity, ended boundary, promise check, after-publication hook, publish gate, decision guard | all red (1, 5, 1, 2, 3, 2, 3, 3, 1 failed); files restored byte for byte                              |
| first decision-guard mutation (`offerId: null` dropped from pause/quantity writes)                                                                                                   | survived; added "a pause judged before the bags went on sale is not written over them" (interleaving) |
| first gate and promise mutations                                                                                                                                                     | broke compilation, not behaviour; replaced by the two above                                           |
| `test:db:local` offer-timezone, offer-weight, location-manager-offer-scope, offer-write-authorization, store-stop, availability (3)                                                  | 8 suites, 431/431                                                                                     |
| `jest --findRelatedTests` (9 files)                                                                                                                                                  | 1 failed: `upload-image-presets` pins 8 upload routes, the T4b photo route is the 9th; count updated  |
| `upload-image-presets.spec.ts` after                                                                                                                                                 | 20/20                                                                                                 |
| OpenAPI: local API, merged, `spec:generate`                                                                                                                                          | additions only (+321 / +381)                                                                          |
| `db:migrate` + `verify:indexes:strict`, throwaway local DB (dropped)                                                                                                                 | no drift                                                                                              |
| `api-property-types`; backend `check:ts`, eslint, prettier; web and mobile `type-check`                                                                                              | 3/3; clean; exit 0, exit 0                                                                            |

### T4c-2 today's number once on sale: tested, committed `d0d4b3ab`

- `PATCH /bag-listings/:id/today` on a day on sale changes the offer's total
  (`OffersService.setListingOfferTotal`): the status follows it, never below
  reserved + sold (`assertCoversCommitted`, shared with `update()`), booked bags
  do not block it, only an offer a listing made. The day reads the offer's
  number. `DayPlan.pickupOver` makes every action refused after the pickup end,
  on sale too. Acceptance 13 covered.
- Owner, 2026-12-01: every path gets a test (success, each refusal, each actor,
  each stored status, races), and each refusal asserts nothing changed.

| Command                                                                                                                                                                                          | Result                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test:db:local` daily-bags, first run (tests written before the service change)                                                                                                                  | red: 5 failed of 64                                                                                                                                                                                                                            |
| same, after; then with the added paths (same number twice, invalid input, strangers, other merchant, suspended, cancelled, offer gone, two races, window moved, non-listing offer)               | 81/81                                                                                                                                                                                                                                          |
| unit `day-plan.util.spec.ts`                                                                                                                                                                     | 67/67                                                                                                                                                                                                                                          |
| mutations (11): commit guard, covers-committed, listing filter, status guard, cache refresh, status machine, view number, on-sale refusal, on-sale branch, published quantity, pickup-over order | all red in the end; 3 survived the first run (cache refresh: the spy was never cleared; status machine: no test reached it; status guard: no race test), one did not compile; tests added, all four red on rerun; files restored byte for byte |
| `test:db:local` offer-update-lifecycle, offer-write-authorization, offer-counts-integrity, availability (3)                                                                                      | 6 suites, 557/557                                                                                                                                                                                                                              |
| backend `tsc`, eslint, prettier                                                                                                                                                                  | clean                                                                                                                                                                                                                                          |
| `jest --findRelatedTests` (5 changed files)                                                                                                                                                      | 13 suites, 242/242                                                                                                                                                                                                                             |
| OpenAPI: local API, merged, `spec:generate`                                                                                                                                                      | descriptions only (5 lines each file)                                                                                                                                                                                                          |
| `api-property-types`; backend `check:ts`; `build:deps`; web and mobile `type-check`                                                                                                              | 3/3; exit 0; exit 0; exit 0, exit 0                                                                                                                                                                                                            |

### Engineer note (2026-12-01): cancel and reopen, audit, shop-pause race: tested (commit below)

- No schema rewrite: bag (`bag_listings`), day (`daily_availability`) and the
  day's offer were already separate. Added `listing_offer_events` (audit) and
  `Establishment.saleRevision` (the claim). Final uniqueness rule in the spec.
- A cancelled day reads `cancelled`; Publish reopens the same offer through
  `updateStatus` (window, bags left, publish gate, suspension); pause and resume
  are refused on it (`DAILY_BAG_CANCELLED`); the shop cannot delete today's
  offer before its pickup ends (`DAILY_BAG_CANCEL_INSTEAD`).
- Publication and reopening claim the shop in their transaction, so a pause in
  the same moment conflicts and one side retries.

| Command                                                                                                    | Result                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| unit `day-plan.util.spec.ts`, first run                                                                    | red: does not compile (state `cancelled` missing)                                                                                                                                                                                                                                          |
| same, after                                                                                                | 82/82                                                                                                                                                                                                                                                                                      |
| `test:db:local` daily-bags, first run after the service change                                             | 6 failed of 116: state not yet documented in the API description (5), and the rejected bookings answer `OFFER_NOT_ACTIVE` (the last bag sells it out), not `OFFER_QUANTITY_UNAVAILABLE`                                                                                                    |
| same, after the API description and that expectation                                                       | 116/116; then 124/124 with the added paths                                                                                                                                                                                                                                                 |
| mutations (25): records, sessions, claim, deletion, day state and rules, reopen branch, conflict handling  | all red in the end; 4 survived the first run (publication record outside its transaction, any status to on sale as a reopening, a second cancel, the re-judge without the offer), 5 did not compile; tests added and mutations rewritten, all 9 red on rerun; files restored byte for byte |
| `test:db:local` availability, offers, admin-offer-list, store-stop, offer-reactivation, offer-counts, boot | 22 suites, 1073/1073                                                                                                                                                                                                                                                                       |
| same offer suites after the lint fix in `update()`, with shop-pause                                        | 4 suites, 389/389                                                                                                                                                                                                                                                                          |
| `jest --findRelatedTests` (12 changed files)                                                               | 151 suites, 2798 passed, 7 skipped (none in the changed specs)                                                                                                                                                                                                                             |
| OpenAPI: local API, merged, `spec:generate`                                                                | the new state value and descriptions only (13 lines each file)                                                                                                                                                                                                                             |
| `db:migrate` + `verify:indexes:strict`, throwaway local DB (dropped)                                       | no drift; `listing_offer_events` has its two indexes                                                                                                                                                                                                                                       |
| `api-property-types`; backend `check:ts`, eslint, prettier; `build:deps`; web and mobile `type-check`      | 3/3; clean; exit 0; exit 0, exit 0                                                                                                                                                                                                                                                         |

### Owner decisions (2026-12-02): delete, admin cancel, hand-made pause: tested (commit below)

- Admin delete removes that offer only: the day lets go of it in the same
  transaction (`offers_listing_day` counts live offers), a `deleted` record is
  written, and Publish makes a replacement. The shop may delete today's offer
  again (`DAILY_BAG_CANCEL_INSTEAD` removed). A deleted daily-bag offer is not
  restored by an administrator (`OFFER_FROM_DAILY_BAG`).
- Admin cancel writes `Establishment.publishingStop` for the Tunis day in the
  cancel's transaction; every publication is refused (`SHOP_PUBLISHING_STOPPED`)
  at the gate and again by the claim in its own transaction. Lifted by
  `DELETE /admin/establishments/:id/publishing-stop` (audited) or by the next
  day. Resuming a pause is not a publication.
- Every write that puts an offer on sale claims the shop, hand-made ones too
  (status to active, form, reactivation, resume).

| Command                                                                                                                | Result                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test:db:local` daily-bags + shop-pause                                                                                | 186/186; 187/187 with the three guard tests added; 3 failed on the first run only on the API contract (route not yet in `openapi.json`), green after the regen                                                                                 |
| mutations (19): claim, stop write, gates, stop rules, claims per path, release, record, index, restore, lift           | all red in the end; 1 survived the first run (the resume race paused the shop before the gate, so the claim was never reached: moved to just before the write), 1 did not compile (rewritten); both red on rerun; files restored byte for byte |
| `db:migrate` + `verify:indexes:strict`, throwaway local DB (dropped)                                                   | no drift; `offers_listing_day` partial `{ listingId: objectId, isDeleted: false }`                                                                                                                                                             |
| `jest --findRelatedTests` (16 changed source files)                                                                    | 155 suites, 3007 passed, 7 skipped (pre-existing)                                                                                                                                                                                              |
| `test:db:local` availability, offers, admin (9 suites), legacy status routes, reactivation history, offer counts, boot | 30 suites: 27 failed first (two offer suites share a shop across tests, so one test's admin cancel stopped the next: reset added; one Konnect test, pre-existing price mismatch); the two offer suites then 179/179                            |
| OpenAPI: local API, merged, `spec:generate`                                                                            | the lift route, its DTO, the audit action, two descriptions                                                                                                                                                                                    |
| backend `check:ts`, eslint, prettier; `api-property-types`; `build:deps`; web and mobile `type-check`                  | exit 0; clean; 3/3; exit 0; exit 0, exit 0                                                                                                                                                                                                     |

### Owner decisions (2026-12-02, second round): stop rule, lift button, audit labels, admin wording, local DB name

- An administrator's cancel stops the shop only for a published offer (ACTIVE,
  SOLD_OUT, PAUSED, SUSPENDED) whose window is still open.
- The admin establishment detail returns `publishingStop` (today's stop, or
  null); the web shows it at the top of the Info tab with a confirmed lift.
- Web `AdminAction` is the generated type; every audit action has a label in en
  / fr / ar (`admin-action-label.ts`), used by the feed and the audit log.
- Admin restore of a daily-bag offer answers `OFFER_RESTORE_DAILY_BAG` (admin
  wording); the offers page now shows any refused restore.
- Local database `toofreshtowaste` (copied from `foodwaste`, indexes migrated,
  8,137 leftover test databases dropped). `foodwaste` stays until the owner
  points `apps/food-waste-backend/.env` at the new name.

| Command                                                                                              | Result                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test:db:local` daily-bags + shop-pause                                                              | 201/201                                                                                                                                                                |
| backend mutations (14): stop rule, published set, window, restore, detail                            | all red in the end; 1 survived (expired with its window open: case added), 2 did not compile (rewritten); all 3 red on rerun (202 tests); files restored byte for byte |
| web tests: label table, stop panel, detail sheet, restore error                                      | 39 new (labels and panel 18, detail 9, restore 6, feed and audit log use the labels 6); 155 across the admin, registration-chain and used-keys suites                  |
| web mutations (10): restore toast, lift (toast, confirm, error, dialog), panel shown, labels, ar key | all red (4 after fixing the runner's path patterns); 2 more for the feed and audit log, red                                                                            |
| web `type-check`, eslint, prettier, `check:design` (baseline: the panel's entry only)                | exit 0; clean; exit 0                                                                                                                                                  |
| `smoke-mongo-init.sh 1` (cold volumes, port 27117)                                                   | 1/1: writable PRIMARY, app user present in `toofreshtowaste`                                                                                                           |
| OpenAPI: local API on `toofreshtowaste`, merged, `spec:generate`                                     | one description line in each file                                                                                                                                      |
| backend `check:ts`, eslint (2 pre-existing warnings in `audit-indexes.ts`), prettier                 | exit 0; clean in changed lines; clean                                                                                                                                  |

**Stopped, not finished (2026-12-02):** Claude Code stopped two runs because the
machine ran low on memory. The full `test:db:local` got through 8 of 233 suites:
7 passed (`daily-bags` among them, with the new case), and 1 failed, the known
Konnect test in `store-page-takedown`. The hook of the backend commit stopped
inside its related unit tests, so nothing was committed. The 12 backend files
are still staged, and the web files and this file are uncommitted. lint-staged
left `stash@{0}` ("automatic backup"), which was checked identical to the
working tree. Next: commit the backend, then the web (each hook runs its related
tests), then the full DB suite on its own. `build:deps` and mobile `type-check`
were not run this round; `packages/shared` changed by one description comment.

**Correction (2026-12-02, third round):** the note above is out of date. The
backend commit did go in after it (`3398c45c`), and `stash@{0}` is gone. The
report given to the owner said otherwise; it was wrong.

### Owner decisions (2026-12-02, third round): generated admin types, leftover English, Konnect test

- The admin establishment routes are documented and contract-checked; the web
  uses the generated types (the hand mirror read 5 fields the API never sent).
- The establishments page, its trial dialog and the audit log read in en / fr /
  ar: type, target and severity labels, relative times, every label.
- The Konnect test pays the grid's price. Konnect stays until ClicToPay replaces
  it. The `foodwaste` names stay until launch.
- Moderators no longer see Users and Establishments in the navigation.

| Command                                                                                                 | Result                                                         |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `test:db:local` `admin-establishment-reads` (new: every read against `openapi.json`)                    | 7/7                                                            |
| `test:db:local` daily-bags + establishment-location-source                                              | 163/163                                                        |
| `test:db:local` store-page-takedown (Konnect fixed)                                                     | 19/19                                                          |
| backend `jest --findRelatedTests` (unit, 11 changed files)                                              | 3 suites, 41/41                                                |
| backend `check:ts`, eslint `--max-warnings=0`, prettier (changed files)                                 | exit 0; clean (the 2 `audit-indexes.ts` warnings fixed); clean |
| OpenAPI: local API, merged, `spec:generate`                                                             | 7 new schemas, 6 route descriptions                            |
| web tests, new: type labels, target labels, detail sheet, trial dialog, audit drawer                    | all green; full web suite 279 suites, 6,380/6,380              |
| web mutations (3): completion rate without `/100`, raw type on the sheet, raw target type in the drawer | 7 tests red (3 + 3 + 1), files restored                        |
| web `type-check`, eslint `--max-warnings=0`, prettier, `check:design`                                   | exit 0; clean; clean; exit 0 (no spacing drift)                |
| `build:deps`, mobile `type-check`                                                                       | exit 0; exit 0                                                 |

**Full `test:db:local` (2026-12-02, after both commits, run alone):** 234
suites, 6,442 of 6,443 passed in 1,075 s. The one failure was
`establishment-documents-private` (not touched by this branch): its `collMod`
ran while Mongoose was still building the `establishments` indexes ("an index
build is currently running"). Alone it passed 3 of 3. Fixed by awaiting
`establishmentModel.init()` in its `beforeAll`, the pattern
`store-page-takedown` already uses; 51/51 after the fix.

### Owner decisions (2026-12-02, fourth round): moderator dashboard, one-tap trial, contact links

- A moderator's dashboard of their five queues; each tile opens its queue.
- "+30 days" in one tap on a trial; the shop's and owner's email and phone are
  links. Approve from the pending card already existed.

| Command                                                                                      | Result                                                                   |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| web tests, new: moderator dashboard (12), one-tap trial and contact links (11), URL tabs (6) | all green                                                                |
| web mutations (13): role branch, missing total as 0, assigned hint, flagged link, URL tabs   | 13 of 13 red, files restored                                             |
| ...one-tap on every plan, not disabled, no notification, silent refusal, tel, owner mailto   |                                                                          |
| ...a tile linking to an admin-only page                                                      |                                                                          |
| web `type-check`, eslint `--max-warnings=0`, prettier (changed files)                        | exit 0; clean; clean                                                     |
| web `check:design`                                                                           | spacing baseline regenerated (the shared fallback moved classes); exit 0 |
| full web suite                                                                               | 281 suites, 6,407/6,407                                                  |

### Owner decisions (2026-12-02, fifth round): the merchant is told about a trial extension

- An extension with "notify" on emails the owner the new end, in their language;
  with it off, nothing is sent.

| Command                                                                                                                                                                                             | Result                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `test:db:local` email-recipient, store-stop, store-page-takedown, establishment-status-cache                                                                                                        | 4 suites, 232/232 (email-recipient 69/69 after the opt-out case)    |
| backend `jest` copy, send-preference, parity, notification routes, engine registration                                                                                                              | 5 suites, 274/274                                                   |
| `preferences-openapi` (new trigger-list check)                                                                                                                                                      | red before `openapi.json` had the trigger, 5/5 after                |
| backend `jest --findRelatedTests` (changed source files)                                                                                                                                            | 94 suites, 1,998 passed, 7 skipped (none added here)                |
| backend mutations (9): notify choice ignored, default as silent, always notify, wrong trigger, owner language ignored, listener or emitter on another name, end date dropped, not an account notice | 9 of 9 red (the last after adding the opt-out case), files restored |
| backend `check:ts`, eslint `--max-warnings=0`, prettier (changed files)                                                                                                                             | exit 0; clean; clean                                                |
| `openapi.json` + `spec:generate`                                                                                                                                                                    | 4 lines each file (the new trigger)                                 |
| `build:deps`, web `type-check`, mobile `type-check`                                                                                                                                                 | exit 0                                                              |

## Handoff 2026-12-03 (work moves to a new conversation)

Read this section first. Branch `feat/merchant-availability-backend`, local
only, never pushed.

### Committed in the session of 2026-12-02

| Commit     | What                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `b41a4cea` | Trial extension emails the merchant (open question 16)                                                                      |
| `fac99855` | Open question 17 recorded (create form said "published" for a draft)                                                        |
| `6b79c8ac` | `useFailureCopy` / `serverReference`: the server's reason + "Reference: ERR-..."                                            |
| `f12cdf29` | 72 web pages show the server's reason + reference; ratchet `failure-copy.ratchet.test.ts`                                   |
| `6d544049` | `POST /offers` takes `publish`: gate first, on sale in one write, refusal stores nothing; form has Publish now / Save draft |
| `1d6fb9a4` | No silent web failures; Blob error bodies parsed in the api client; plain-fetch forms; translated strings                   |
| `8834d3ef` | Add-location sends real data (no placeholders); locale-routing ratchet; admin + organization pages translated               |
| `a43b4949` | Dialog close label translated; breadcrumbs from the sidebar map; shared Switch; next/image avatars                          |

Full web suite at `a43b4949`: 310 suites, 6718 tests passed.

### Uncommitted and UNVERIFIED (two helpers stopped by a usage limit)

Both batches are in the working tree. Verify each (read the diff, run its
gates), finish what is missing, then commit each batch on its own.

**A. PR 1 T5 + backend gaps.** Files: `apps/food-waste-backend/**`,
`packages/shared/openapi.json` + `src/types/generated/api.generated.ts`,
`scripts/mutate-changed.sh`, `scripts/mutation-survivors.mjs`,
`scripts/__tests__/local-db-scripts.test.mjs`, and the spec's Decisions section
"PR 1 T5: the default bag at every activation" (uncommitted, describes this
code). Brief it was given:

- T5: `ensureDefaultBagListing` after each of the six activation writes;
  idempotent (partial unique index on `isDefault`, E11000 = losing writer);
  prefilled from the shop's most-used offer made by hand (never the value
  promise), else plain defaults; release step `default-bag-listings` (batched,
  idempotent, nothing while the flag is off); `activation-paths.spec.ts`;
  `default-bag-listing.integration.spec.ts`. New files:
  `availability/default-bag-listing.{module,service}.ts`,
  `availability/utils/default-bag-listing.util.ts` (+ spec),
  `database/release-steps/default-bag-listings.ts`,
  `test/helpers/default-bag-listing-stub.ts` (the many modified admin / auth /
  users specs add it to their TestingModules).
- Gap a: `daily-bags.integration.spec.ts` "an administrator's cancel" block
  failed in a whole-file run (Mongoose connection timeout), passed alone, also
  on HEAD. Root cause and fix; the whole file must pass in one run.
- Gap b: `POST /offers` response DTO (`offers/DTO/created-offer.dto.ts`),
  openapi regenerated, `assertFetchContract` in
  `offer-create-publish.integration.spec.ts`.
- Gap c: one helper for the actor object `offers.service.ts` built 4 times.
- Gap d: `mutate:changed` reports survivors only from the mutated files.
- Last known state: waiting on a Stryker DB run; no gate results reported.
  Gates: `check:ts`, eslint + prettier, the new specs + related `test:db:local`,
  the whole daily-bags file in one run, `verify:indexes:strict` (schema index
  changed), `mutate:changed` scoped to the covering spec, web + mobile
  `type-check` (packages/shared changed).

**B. Web round 4.** Files: `apps/web/**` (modified admin pages switch to a new
web Sheet wrapper `components/ui/sheet.tsx`),
`packages/ui/src/components/sheet.tsx`. Items:

1. Sheet close label translated (`dialog.close`) and RTL-correct (`end-4`), web
   wrapper, `dialog-imports.ratchet.test.ts` extended to sheets (in progress
   when stopped).
2. Analytics header Export: send the date range and the route's real format,
   file name and extension, reason + reference; remove it if no range exists.
3. Remove the analytics Reports tab (4 reports nothing produces) and its keys.
4. `DESIGN.md` §13.17: the profile leaderboard toggle now uses the shared
   Switch.
5. `notifications-engine-tabs` and `trend-chart` tests fail under full-suite
   load: make them deterministic; run the full web suite twice.

Items 2 to 5 were probably not started. Gates: web `type-check`, eslint
`--max-warnings=0`, prettier, ratchet / i18n suites, `check:design`, full web
suite twice.

### Remaining work, in order

The owner (2026-12-02): "we should not have not fixed ones when you finish": fix
what is noticed along the way; only owner-only steps may remain, as ACTION
REQUIRED.

1. Finish, verify and commit A, then B.
2. Backend `mostActiveDay` (admin users) is sent as an English label ("Mon Mar
   02 2026"); send an ISO date and drop the web-side parsing.
3. T6 sweep and alerts (plan T6; spec "Alerts"; acceptance 1, 2, 5, 6, 15, 18).
4. T7 item taxonomy (plan T7).
5. T8 gate (plan T8), with the four adversarial-review lenses as separate
   agents. Consider fast-check property tests for `dayPlan` / `dayRefusal` and
   "a quantity never goes below the booked bags" (exact pin, lockfile,
   `.claude/rules/dependencies.md`).
6. PR 2a firebase-admin 14.5.1 (plan; branch `chore/firebase-admin-14` from
   master).
7. PR 2b browser alerts (plan). Needs the owner's Firebase web config (web app
   config, VAPID key) in env: build everything else, read it from env, and ask.
8. PR 3 merchant dashboard (plan PR 3; spec "Web (PR 2)"): Today's bags,
   Surprise Bags section and form, shop Pause / Resume, offer Pause / Resume and
   PAUSED labels (`offer-card.tsx` shows `paused` as Draft today), a daily-bag
   marker on offers, item picker, Allow alerts. The sixth-round decision
   supersedes "its behaviour does not change" for the create form. Re-confirm
   C16 (Surprise Bag out of the create form) with the owner. Less work: "Repeat
   yesterday" suggests a daily bag when the same offer comes back day after day.
9. Update the explainer page
   `C:\Users\EL-MECHKAT\AppData\Local\Temp\offer-model\offer-model.html` (it
   predates Publish now / Save draft and T5).

### Owner-only steps (ACTION REQUIRED, never done by the assistant)

- Spike S: a real web push on the owner's Android phone and a computer.
- Firebase console: web app config and VAPID key for PR 2b.
- Merge and deploy: never push or merge without the owner's explicit OK for that
  push. A merge to master deploys the API (Render) once checks pass. Before a
  deploy: `db:migrate:status` read-only against production; the flag
  `FEATURE_DAILY_AVAILABILITY` stays off until the owner switches it on.

### Open owner questions

- Less-work list "2 and 3": taken as idea 3 (prefill the default bag, built in
  T5) and idea 4 ("Repeat yesterday" suggests a daily bag, PR 3). Confirm.
- Analytics Reports tab: removed (B item 3) because nothing produces those
  reports; the owner may want them built instead.

### Owner asked: Temporal, XState, Effect, fast-check, OpenTelemetry

Answer in the final report (draft, verify before stating):

- **Temporal:** not now. Deadlines already live in MongoDB with Bull for
  punctuality and catch-up sweeps (`domain.md`); a cluster would add ops cost
  for no current gain. Revisit for long multi-step payment flows (ClicToPay).
- **XState:** not as a runtime dependency. Day states are a pure derivation
  tested over the whole enum; order chains could get one transition table with
  exhaustive tests.
- **Effect:** no. A paradigm change across a NestJS codebase; the error catalog,
  `readApiError` and `useFailureCopy` already give typed, translated errors with
  a reference.
- **fast-check:** yes, as an exact-pinned devDependency for pricing splits,
  stock reservations and the daily-bag rules.
- **OpenTelemetry:** later. Sentry already traces (its Node SDK is built on
  OpenTelemetry); add exporters when there is more than one service to follow.

### How the last session worked (keep)

- At most two helper agents at once, on disjoint files; helpers never commit;
  the main session reads the report, then commits by file list.
- Stryker scoped to the spec that covers the changed lines: one DB mutation run
  over 58 related specs ran more than an hour and was stopped.
- When a helper stops (usage limit), kill its stale background test and Stryker
  runs; a new conversation cannot resume an old helper, so re-dispatch it with
  the brief above.

## Session 2026-12-03

| Step                        | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Batch B (web round 4)       | **tested, committed** `c440b74a`: sheets close in every language; audit-log export sends its range and saves the CSV text; analytics Export and Reports tab removed; flaky chart/tabs tests settle chunks inside act; full web suite green twice (311 suites, 6740 tests)                                                                                                                                                                                                                                                                                                                                                    |
| Batch A (T5 + gaps a-d)     | **tested**: `check:ts` 0; 19 DB suites, 1022 tests (local MongoDB was stopped first: `docker start foodwaste-mongodb`); `verify:indexes:strict` 0 missing / 0 mismatched (the local `offers_listing_day` was an older build of this branch's index, rebuilt locally); mobile `type-check` 0; generated API types match `openapi.json`; mutation scoped to `default-bag-listing.integration.spec.ts` (`STRYKER_DB_SPECS`), survivors answered by tests (dry run counts, index on a real run, ties by `_id`, a non-duplicate write error) or by a comment (the read before the insert is a shortcut the index makes redundant) |
| `mostActiveDay`             | **tested, committed** `b575a87c`: ISO date from the API, the web words it in its language                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| T6 sweep and alerts         | in progress (helper)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| T7 item taxonomy            | **tested, committed** `eeec8a2e`: shared `OFFER_ITEM_IDS` (12 canonical categories + `other`), `OfferItemSchema`, `categoriesOfItems`; DTO, schema, OpenAPI parity; 44 DB tests; scoped mutation                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Open questions 5, 6, 8      | verified already fixed in code (order creation reads `isActive`; mobile `NOT_ORDERABLE` has PAUSED; `confirmSale` accepts every status that holds reservations)                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Open question 7             | **tested, committed** `4b75806b`: paused and suspended offers have their own label and tab, with Pause and Resume                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| PR 2a firebase-admin 14.5.1 | **tested, committed** on `chore/firebase-admin-14` (`800ea3ec`, `985d7155`): pin 14.5.1; overrides websocket-driver ^0.8.2, engine.io ^6.6.12, ws ^8.23.0, cross-spawn@^7 ^7.1.0, 0 high/critical; backend 7019 tests, web 6286, mobile 8223 (+4 Metro blockList checks that only fail inside `.worktrees`, 12/12 in the main checkout); web build 0. **To do:** mobile `check:release-bundle` in the main checkout once this lockfile reaches the feature branch (Metro blocks `.worktrees` by design)                                                                                                                      |

## Closed (2026-12-06 audit)

Shipped in #218 (695a5106); the spec `merchant-daily-availability.md` is done.
