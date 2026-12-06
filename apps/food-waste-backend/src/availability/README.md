# Availability Module

> **Status:** ⚠️ In Development (behind `FEATURE_DAILY_AVAILABILITY`) **Owner:**
> Backend **Last Updated:** 2026-12-03

## Overview

What a shop puts on sale and when: the shop's own pause of its orders, its
Surprise Bag listings (one bag, its week and its pickup window), each bag's day
(today's number, a pause, the offer that put it on sale, the last refusal), and
the one-minute sweep that alerts the shop and publishes automatic bags. The
domain rules live in `.claude/work/merchant-daily-availability.md` and
`.claude/rules/domain.md`.

---

## Responsibilities

- 🛑 **Shop pause:** the shop stops taking orders and its offers on sale pause
  with it, in one transaction (`ShopPauseService`); resuming puts back what the
  pause took.
- 🔒 **Owner hold:** a shop whose owner's account is not ACTIVE takes no new
  order; its offers on sale pause with scope `owner` and nothing goes on sale
  until the owner is ACTIVE again, booked orders kept (`OwnerHoldService`, run
  by `OwnerHoldListener` on every status write, `user.status_written`, and by
  `OwnerHoldSweepTask` every 10 minutes as the catch-up). Closed owners hold
  too. Drafts and bag set-up still work; Publish, Retry and Resume sale are
  hidden while held, and each path that puts an offer on sale reads the owner
  now (`OffersService.settleOwnerHold`).
- 🧺 **Bag listings:** create, edit, switch off and on, image upload
  (`BagListingsService`); a complete bag needs the value promise
  (`DAILY_BAG_VALUE_PROMISE`) and a sale time before the pickup ends
  (`DAILY_BAG_SALE_TIME`). Pricing follows the offer rule (`discountPercentOf`
  in `@foodwaste/shared`, 40 to 90 %).
- 📅 **Today's bags:** where each bag stands today, derived on every read and
  never stored (`dayPlan`), and what the server accepts on it now (`actions`,
  from `dayActions`: the day's, then `pauseSale` / `resumeSale` on its offer's
  own routes, judged by the rule those routes refuse by, `pauseRefusal` /
  `resumeRefusal`); today's number, pause, resume and Publish
  (`DailyBagsService`). One live offer per bag per day; a cancelled day goes
  back on sale as the same offer; a deleted offer lets go of its day, which may
  then be published again.
- ⏰ **Sweep:** every minute (`DailyBagsSweepTask`, locked): the prompt 20
  minutes before a bag that asks every day goes on sale, the notice 15 minutes
  before an automatic one, and the automatic publication from its sale time
  until the pickup ends, as the shop's owner (`DailyBagsSweepService`).
- 🔔 **Alerts:** push to the owner and the shop's location managers, each in
  their language, at most once per bag per day (`DailyBagAlertsService`).
- 🎁 **Default bag:** a shop that becomes ACTIVE gets one default bag, set up
  later by the shop (`DefaultBagListingService`, its own module).

---

## Architecture

### Module Structure

```
availability/
├── availability.module.ts         # AvailabilityModule
├── default-bag-listing.module.ts  # DefaultBagListingModule (no cycle with establishments/admin)
├── bag-listings.controller.ts     # bags: list, create, edit, switch, image
├── daily-bags.controller.ts       # today's bags: read, number, pause, resume, publish
├── shop-pause.controller.ts       # the shop's own pause
├── bag-listings.service.ts
├── daily-bags.service.ts          # the one publication (shop and sweep)
├── daily-bags-sweep.service.ts    # one run of the sweep
├── daily-bags-sweep.task.ts       # @Cron, CronLockName.DAILY_BAGS_SWEEP
├── daily-bag-alerts.service.ts
├── default-bag-listing.service.ts
├── shop-pause.service.ts
├── dto/                           # bag-listing, daily-bag, shop-pause
├── schemas/                       # bag-listing, daily-availability
├── utils/                         # day-plan, sweep clock, setup, default bag (pure)
└── __tests__/                     # real-MongoDB HTTP specs, registration and activation chains
```

### Dependencies

**Imports:** `CommonModule`, `EstablishmentsModule` (shop staff checks, the sale
claim), `OffersModule` (`OffersService`: the publication, a listing offer's
total, reopening), `NotificationsModule` (push), and the models `BagListing`,
`DailyAvailability`, `Offer`, `Establishment`, `User`.

**Exports:** none from `AvailabilityModule`. `DefaultBagListingModule` exports
`DefaultBagListingService` to the paths that make a shop ACTIVE (every one is
listed in `__tests__/activation-paths.spec.ts`).

### Database Schemas

| Schema              | Collection           | Purpose                                    | Key Indexes                                                                                                                                        |
| ------------------- | -------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BagListing`        | `bag_listings`       | A shop's Surprise Bag: week, pickup, price | `bag_listings_establishment_created`, `bag_listings_status` (the sweep), `bag_listings_one_default_per_shop` (unique, partial `isDefault: true`)   |
| `DailyAvailability` | `daily_availability` | One bag's day: decisions, offer, alerts    | `daily_availability_listing_day` (unique), `daily_availability_day_quantity` (partial `quantity` exists: the sweep), `daily_availability_shop_day` |

Subdocument schemas (`BagWeek`, `BagDay`, `DayAlert`, `DayFailure`, ...) stay
private to their files: an exported one would be registered as a collection
(`database/__tests__/schema-registry.spec.ts` walks them at any depth).
`offers_listing_day` (partial unique, live offers only) on `offers` holds one
live offer per bag per day.

---

## API Endpoints

All under `/api/v1`, `JwtAuthGuard` + `RolesGuard`, roles `merchant` and
`location_manager` (their own shop only: `ESTABLISHMENT_NOT_YOURS`). The bag and
day routes answer `DAILY_BAGS_UNAVAILABLE` (403) while the feature is off.

| Route                                                       | Purpose                                                   |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| `PATCH /establishments/:id/orders/pause`                    | Pause the shop's orders (offers on sale pause with it)    |
| `PATCH /establishments/:id/orders/resume`                   | Take orders again                                         |
| `GET /establishments/:id/bag-listings`                      | The shop's bags, default first                            |
| `POST /establishments/:id/bag-listings`                     | A complete bag, active at once                            |
| `PATCH /bag-listings/:id`                                   | Edit a bag                                                |
| `PATCH /bag-listings/:id/deactivate`/`activate`             | Switch a bag off or on                                    |
| `PUT /bag-listings/:id/image`                               | The bag's photo                                           |
| `GET /establishments/:id/bag-listings/today`                | Each bag today: `state`, `actions`, number, offer         |
| `PATCH /bag-listings/:id/today`                             | Today's number (before sale: the day's; on sale: offer's) |
| `PATCH /bag-listings/:id/today/pause`/`resume`              | Pause today, or take the pause back                       |
| `POST /bag-listings/:id/today/publish`                      | Yes / Publish / Retry: on sale now                        |
| `GET /establishments/:id/bag-listings/suggestions`          | Offers made by hand that came back, as daily bags         |
| `POST /establishments/:id/bag-listings/suggestions/dismiss` | "Not now" (`{ key }`), 14 days, every device              |

Every 2xx body is documented (`packages/shared/openapi.json`) and held to it by
the HTTP specs (`assertFetchContract`).

---

### Daily bag suggestions

Less-work idea 3 (owner answers 2026-12-04), `BagSuggestionsService`, rule in
`utils/bag-suggestion.util.ts`. A Surprise Bag offer made by hand (no
`listingId`), put on sale at least once (`publishedAt`, not a draft), counts the
Tunis day of its `availableFrom`. The same offer is the same title (case and
spacing aside) and the same items in any order (`bagSuggestionKey`): offers keep
no link to the one they repeat. On at least 3 consecutive days, the last today
or yesterday, it is suggested, unless an **active** bag of the same name exists
or the shop said "Not now". `listing` holds the fields of
`POST /establishments/:id/bag-listings` from the latest offer, so accepting is
that route. "Not now" is stored per shop and suggestion
(`bag_suggestion_dismissals`, TTL on `until`) for 14 days, then the suggestion
comes back if the offer still does. A reactivated offer is one document, so it
counts only the day of its last sale.

## Key Services

### DailyBagsService

- `today(establishmentId, actor)`: each bag today; reads only.
- `setQuantity`, `pause`, `resume`, `publish`: judged by `dayRefusal` on the day
  as read, written only to a day still off sale and still as judged
  (`DAILY_BAG_CHANGED` otherwise).
- `publishOnSchedule(listing, now, owner)`: the sweep's publication, through the
  same transaction as Publish; a technical failure is retried at most
  `DAILY_BAG_MAX_ATTEMPTS` (3) times, then the day is `failed` with
  `DAILY_BAG_PUBLISH_FAILED`. The pickup end is judged on the clock at write
  time (`DAILY_BAG_WINDOW_OVER`, recorded).
- `refuseOnSchedule(listing, now, code)`: a refusal recorded without a try
  (`DAILY_BAG_OWNER_INACTIVE`).

### DailyBagsSweepService

`run()`: reads today's days given a number and the active bags the week or that
number puts on today, then for each bag due (`sweepStepAt`) whose day is
`planned` or `adjusted`: the alert (to a shop that may publish now) or the
automatic publication (only while the owner's account is ACTIVE). Each bag on
its own: one failing does not stop the rest.

### DailyBagAlertsService

`send(alert)`: claims the day's alert (`prompt` / `notice`) before sending; a
transient failure gives the claim back while tries remain; a shop with nobody to
tell keeps the claim, records `reached: []`, logs a warning and does not count
it as sent.

---

## Configuration

| Variable                     | Effect                                                 |
| ---------------------------- | ------------------------------------------------------ |
| `FEATURE_DAILY_AVAILABILITY` | `"true"` turns the bags, today's bags and the sweep on |
| `WEB_FRONTEND_URL`           | The dashboard link in alerts (none when it is not set) |

Cron slot `CronSchedule.DAILY_BAGS_SWEEP` (second 35 of every minute), lock
`CronLockName.DAILY_BAGS_SWEEP` with `CronLockTtl.QUICK`.

---

## Testing

```bash
pnpm --filter @foodwaste/backend test src/availability                  # unit (day plan, sweep clock, setup, registration)
pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__   # real MongoDB, HTTP
```

- `daily-bags.integration.spec.ts`: today's bags over HTTP, including the table
  proving each listed action succeeds and each unlisted one is refused.
- `daily-bags-sweep.integration.spec.ts`: alerts, automatic publication, the
  owner's account, a run crossing the pickup end, and the sweep's two reads
  through their indexes (`explain`).
- `daily-bags-sweep-registration.spec.ts`: provider, cron slot and lock.
- `activation-paths.spec.ts`: every write that makes a shop ACTIVE calls
  `ensureDefaultBagListingSafely`.

---

## Security Considerations

- Shop staff only, on their own shop (`assertShopStaffOf`); every id param goes
  through `@ObjectIdParam`.
- DTOs validated with `class-validator` (whitelist); the value promise must be
  given for the bag's original price.
- The automatic publication acts as the owner and runs only while the owner's
  account is ACTIVE; a day failed only for that (`DAILY_BAG_OWNER_INACTIVE`)
  goes on sale at the next run once the owner is ACTIVE again.

---

## Performance

- The sweep's first two reads use `daily_availability_day_quantity` and
  `bag_listings_status` (proved with `explain('queryPlanner')`); the rest are
  `$in` reads of the due bags only. Reads are `.lean()` with `.select()`.
- Today's view is one read of the shop's days and one `$in` read of their
  offers.

---

## Error Handling

All codes are in `common/errors/catalog` (en, fr, ar).

| Code                          | HTTP | Meaning                                                    |
| ----------------------------- | ---- | ---------------------------------------------------------- |
| `DAILY_BAGS_UNAVAILABLE`      | 403  | The feature is off                                         |
| `DAILY_BAG_NOT_FOUND`         | 404  | No such bag                                                |
| `DAILY_BAG_SETUP_NEEDED`      | 400  | The bag is not complete                                    |
| `DAILY_BAG_VALUE_PROMISE`     | 400  | The value promise is missing or no longer matches          |
| `DAILY_BAG_SALE_TIME`         | 400  | Sale time not before the pickup end                        |
| `DAILY_BAG_SWITCHED_OFF`      | 400  | The bag is switched off                                    |
| `DAILY_BAG_PAUSED_TODAY`      | 400  | Paused for today: resume first                             |
| `DAILY_BAG_STATE_UNCHANGED`   | 400  | Already in that state                                      |
| `DAILY_BAG_WINDOW_OVER`       | 400  | Today's pickup has ended (also recorded on a late write)   |
| `DAILY_BAG_ALREADY_PUBLISHED` | 400  | On sale: pause or resume the offer itself                  |
| `DAILY_BAG_CANCELLED`         | 400  | Cancelled: nothing on sale to pause                        |
| `DAILY_BAG_CHANGED`           | 409  | The day changed meanwhile                                  |
| `DAILY_BAG_PUBLISH_FAILED`    | day  | Tries spent, or refused for a reason not the shop's; Retry |
| `DAILY_BAG_OWNER_INACTIVE`    | day  | Owner's account inactive (shop held); retried once active  |

A day's `failure.code` is always one of `DAY_FAILURE_CODES` in
`@foodwaste/shared`: a publish gate refusal (`PUBLISH_GATE_ERROR_CODES`) as
itself, `DAILY_BAG_WINDOW_OVER`, `DAILY_BAG_OWNER_INACTIVE`, and
`DAILY_BAG_PUBLISH_FAILED` for any other refusal of the publication (the caller
of Publish is still answered that refusal).

---

## Monitoring & Logging

- `DailyBagsSweepTask` logs one line per run that did something (prompts,
  notices, published) and an error line for a failed run.
- The sweep logs each bag's failure with its id; the alerts log each person a
  push did not reach and a shop with nobody to tell.

---

## Related Modules

| Module                 | Relationship | Purpose                                                   |
| ---------------------- | ------------ | --------------------------------------------------------- |
| `OffersModule`         | Imports      | Publication, a listing offer's total, reopening, deletion |
| `EstablishmentsModule` | Imports      | Staff checks, the sale claim, `publishingStop`            |
| `NotificationsModule`  | Imports      | Push alerts                                               |
| `AdminModule`          | Uses default | `DefaultBagListingModule` on approval paths               |
| `EstablishmentsModule` | Uses default | `DefaultBagListingModule` on an admin's PATCH to ACTIVE   |

---

**Last Reviewed:** 2026-12-03
