---
status: done
scope: cross-app
gate:
  PR 0 check:lockfile + API image build; PR 1 pnpm --filter @foodwaste/backend
  check:all + test:db:local + verify:indexes:strict + mutate:changed; PR 2 the
  same + Android regression specs; PR 3 pnpm --filter @foodwaste/web type-check
  + test + check:design + check:bundle
progress: .claude/work/merchant-daily-availability.progress.md
---

# Merchant daily availability (scheduled Surprise Bags)

> Owner requirements of 2026-11-30, the owner's plan review the same day, and
> the owner's redesign of 2026-12-01 (alerts instead of email; Surprise Bags
> leave the create form; see Decisions). Dynamic pricing is deferred
> (`dynamic-pricing.md`); the specific-items picker has its own plan
> (`offer-item-types.md`). Implementation is NOT authorized: the owner
> authorizes PR 1 separately. Every statement about existing code cites the file
> and line read on 2026-11-30 or 2026-12-01.

## Intent

A shop sets up each Surprise Bag once: contents value, price, quantity per
weekday, the time it goes on sale. Every planned day, 20 minutes before that
time, the shop's phone or computer gets an alert asking to publish; one tap on
Yes puts the bags on sale at once, with that setup. A shop with steady leftovers
can switch a bag to automatic: it then goes on sale by itself at its time, after
an informative alert 15 minutes before. Everything can be changed before and
after. The goal is the least possible work for the owner and the staff. No POS,
no stock detection, no email.

## Constraints

- **Owner (2026-11-30):** web dashboard only (merchants have no mobile app);
  weekly schedule per bag; never publish an unconfirmed quantity; no 20:00
  constant; no maximum number of bags; edit, deactivate, reactivate; a new
  merchant starts with one default Surprise Bag; contents vary daily.
- **Owner review (2026-11-30):** two PRs for this feature; no POS, stock
  detection, dynamic pricing, merchant mobile app or unrelated refactoring;
  authentication, authorization, pricing validation, order behaviour and manual
  offers kept as they are; nothing deployed before implementation, tests, review
  and index validation are complete.
- **Owner (2026-12-01):** no email; manual offers and "reactivate" stay as they
  are; Surprise Bag leaves the create-offer form; the least work for the staff.
- **Existing rules kept** (read 2026-11-30):

  | Rule                                                                          | Where                                                                                                                                |
  | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
  | `create()` saves a DRAFT on purpose: an unapproved shop may prepare, not sell | `offer.schema.ts:79`, `offers.service.ts:791-848`; decision in `merchant-commission-wallet.md` (2026-09-20)                          |
  | Going on sale passes `publishGate` (owner, approved, trading)                 | `offers.service.ts:3586-3602`, `assertCanPublish` `:3629`                                                                            |
  | Discount 40-90 %, one pricing check                                           | `offer.schema.ts:87`; `calculateAndValidatePricing`                                                                                  |
  | Pickup slots: sum(maxOrders) <= total                                         | `validatePickupSlotsAgainstQuantity` (`offers.service.ts:822-825`)                                                                   |
  | A new total never goes below the booked bags                                  | `bagsGuard` (`offers.service.ts:475-481`)                                                                                            |
  | A GET never creates a record                                                  | owner rule 2026-11-14, enforced by tests                                                                                             |
  | Cron slots and lock names                                                     | `cron-schedule.constant.ts`, `CronLockService.runExclusive`                                                                          |
  | Order keeps the price it was booked at                                        | `order.service.ts:2616-2627`                                                                                                         |
  | A release step converts nothing while its feature is off                      | `.claude/rules/backend-architecture.md` (Release steps)                                                                              |
  | Web CSP is one file, tested                                                   | `apps/web/content-security-policy.js:61` (connect-src), `:68` (worker-src); `src/__tests__/security/content-security-policy.test.ts` |

## Conflicts with the existing code (each resolved below)

| #   | Conflict                                                                                                                                                                                                                                                                                                                                                                    | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | `Offer.isRecurring` / `recurringDays` exist but nothing generates from them (backend DTO, schema, `packages/shared` schemas and types; no web or mobile code sends them)                                                                                                                                                                                                    | Not used by this feature. Removal is a separate cleanup (proposed simplification S5).                                                                                                                                                                                                                                                                                                                                         |
| C2  | An offer is one sale with fixed dates, orders and stats; a bag setup is a template that repeats                                                                                                                                                                                                                                                                             | New `bag_listings` collection; each day's sale is an ordinary offer created from it. Rejected: reusing Offer as the template.                                                                                                                                                                                                                                                                                                 |
| C3  | Offers have no unique index; nothing stops two workers publishing the same day twice                                                                                                                                                                                                                                                                                        | New `daily_availability` collection, unique `(listingId, date)`; offer carries `listingId` + `availabilityDate` with a partial unique index.                                                                                                                                                                                                                                                                                  |
| C4  | `create()` and `publishGate` take a request user; the sweep has none                                                                                                                                                                                                                                                                                                        | Split `create()` into "check the actor" and "build and save"; the sweep acts as the shop's owner through the same gate.                                                                                                                                                                                                                                                                                                       |
| C5  | Default bag vs "a GET never creates a record"                                                                                                                                                                                                                                                                                                                               | Created by both writes that make a shop ACTIVE: `approveEstablishment` (`establishment-management.service.ts:627`) and `updateEstablishmentStatus` to ACTIVE (`:724-795`, no approval event), plus a release step that converges any shop missed.                                                                                                                                                                             |
| C6  | Default bag vs required price (40-90 %)                                                                                                                                                                                                                                                                                                                                     | The default bag starts as `setup_needed` and never publishes until completed.                                                                                                                                                                                                                                                                                                                                                 |
| C7  | "Original value where applicable" vs required `originalPrice`                                                                                                                                                                                                                                                                                                               | Required for every Surprise Bag; owner, 2026-11-30.                                                                                                                                                                                                                                                                                                                                                                           |
| C8  | No bag category exists                                                                                                                                                                                                                                                                                                                                                      | New shared enum `BagCategory`, stored on the listing only (S4).                                                                                                                                                                                                                                                                                                                                                               |
| C9  | Establishments have no time zone                                                                                                                                                                                                                                                                                                                                            | Tunis time (`TimezoneUtil`, `Africa/Tunis`).                                                                                                                                                                                                                                                                                                                                                                                  |
| C10 | The login redirect keeps only the path (`apps/web/src/middleware.ts:325`)                                                                                                                                                                                                                                                                                                   | An alert opens a path (`/merchant/dashboard`), never a query string.                                                                                                                                                                                                                                                                                                                                                          |
| C11 | No shared weekday or time picker on web                                                                                                                                                                                                                                                                                                                                     | One shared schedule component for the bag form.                                                                                                                                                                                                                                                                                                                                                                               |
| C12 | "Repeat yesterday" and "Your usual offers" would copy listing-made offers (`offer-shortcuts.util.ts`)                                                                                                                                                                                                                                                                       | Exclude offers that carry a `listingId`.                                                                                                                                                                                                                                                                                                                                                                                      |
| C13 | No existing status is a safe pause                                                                                                                                                                                                                                                                                                                                          | New offer status `PAUSED`, reachable only through this feature.                                                                                                                                                                                                                                                                                                                                                               |
| C14 | **The web dashboard cannot receive notifications today**: no service worker, no push subscription, no Firebase web SDK (searched `apps/web/src`, `apps/web/public`; only `site.webmanifest` exists, `display: standalone`)                                                                                                                                                  | Reuse the backend's Firebase push (`push-notification.service.ts:175`, `sendEachForMulticast` `:336`) and the existing device-token route (`POST /notifications/device-token`, `notifications.controller.ts:346`; tokens in `notification-preference.schema.ts:157-158`). The web app gets the Firebase messaging SDK, a service worker and an "Allow alerts" button; CSP `connect-src` adds the Firebase registration hosts. |
| C15 | The order's stock reservation write has no status filter (`order.service.ts:499-516`); the status is read before it (`:2512-2518`) in the same transaction (`:452`)                                                                                                                                                                                                         | PR 1 adds `status: ACTIVE` to that write as a second guard, with a test.                                                                                                                                                                                                                                                                                                                                                      |
| C17 | The push sender fixes the web block: one `tag` for every message (alerts for two bags replace each other), `requireInteraction: false`, no vibration, icon and badge paths that do not exist in `apps/web/public` (`push-notification.service.ts:303-316`); `PushDispatchOptions` has no web fields; `fcmOptions.link` must be an absolute https URL (firebase-admin types) | PR 1 adds web options (tag per bag and day, requireInteraction, vibrate, absolute link through `websiteLink`) and fixes the icon path.                                                                                                                                                                                                                                                                                        |
| C18 | A listing-made offer reactivated with `PATCH /offers/:id/reactivate` would keep its old day (`offers.service.ts:3796`)                                                                                                                                                                                                                                                      | Refused for listing-made offers (`OFFER_FROM_DAILY_BAG`); manual offers unchanged.                                                                                                                                                                                                                                                                                                                                            |
| C16 | Surprise Bag is the default type of the one-off create form (`surprise-bag-panel.tsx:45`, `:165`), opened from the dashboard home and the Offers page                                                                                                                                                                                                                       | PR 2 removes it from `BAG_TYPE_OPTIONS`; Specific items becomes the default. It ships in the same release as the new Surprise Bags section, never before.                                                                                                                                                                                                                                                                     |

## Design

> Read with Decisions "2026-12-01 (assistant, reconciliation of that brief with
> the code)": where this section disagrees with it (PAUSED for any offer, the
> shop pause, day records without a status copy, canonical categories instead of
> `BagCategory`, the PR split), the reconciliation wins. The engineering plan is
> `merchant-daily-availability.plan.md` (v2).

### Bag setup (`bag_listings`)

`establishmentId`, `name`, `category` (`BagCategory`), `description`
(customer-facing, 20-1000 like offers), `pricing` {`originalPrice`,
`discountedPrice`} (required, 40-90 %), `valuePromise`, `image`, `pickupWindow`
{`start`, `end`, `HH:mm`, same day}, `saleTime` (`HH:mm`, the time the bags go
on sale, before `pickupWindow.end`), `weekly` (7 days: `enabled`, `quantity`
1-1000), `autoPublish` (default false), `status`
(`setup_needed | active | inactive`), `isDefault`. One default per shop (partial
unique index). No count limit.

### Original value: the merchant's promise

Every bag sold holds food worth at least the original value at normal prices,
whatever is inside that day. The form states it and the merchant accepts it;
`valuePromise` {`originalPrice`, `acceptedAt`, `acceptedBy`}. A listing whose
promise does not match its current value cannot be active or publish.

### One bag, one day (`daily_availability`, unique `listingId + date`)

Two modes, chosen per bag:

|                                                | Asks every day (default)                                                  | Automatic (merchant switched it on)                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `saleTime - 20 min`                            | **Alert:** "Publish your 8 Surprise Bags?" (sound, vibration)             | nothing                                                                                                               |
| `saleTime - 15 min`                            | nothing                                                                   | **Notice:** "Your 8 Surprise Bags go on sale automatically at 20:00. Change or pause before then." (sound, vibration) |
| Merchant taps Yes, or Publish on the dashboard | **On sale at once** (the bags are packed), any time before the pickup end | on sale at once                                                                                                       |
| `saleTime` with no answer                      | **nothing goes on sale**                                                  | on sale with the scheduled quantity                                                                                   |
| Pause today                                    | nothing goes on sale                                                      | nothing goes on sale                                                                                                  |

```
(no record)   planned from the schedule; reading it stores nothing
  change quantity -> adjusted (today's quantity; beats the schedule)
  pause today     -> paused   (resume -> planned / adjusted)
  Yes / Publish   -> published (offer ACTIVE, at once)
  automatic bag at saleTime, not paused -> published
  publication refused or failed          -> failed (reason) -> Retry -> published
published: change quantity -> offer total changes (never below booked bags)
           pause  -> offer PAUSED; resume -> offer ACTIVE (SOLD_OUT if every bag is booked)
           shop cancels the offer -> cancelled (no booking may be held)
cancelled: Publish -> the same offer back on sale (reopened), while its window is open
           change quantity -> the cancelled offer's total (it stays cancelled)
           pause / resume  -> refused (DAILY_BAG_CANCELLED)
pickup end passed -> no further change; the offer ends like any offer
```

### Uniqueness (final rule, 2026-12-02)

| Collection             | Rule                                                                                                            | Enforced by                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `bag_listings`         | Many bags per shop; at most one default bag per shop                                                            | `bag_listings_one_default_per_shop`                       |
| `daily_availability`   | One record per bag per day (`listingId + date`)                                                                 | `daily_availability_listing_day`                          |
| `offers`               | One live offer per bag per day (`listingId + availabilityDate`); deleted ones do not count; hand-made unlimited | `offers_listing_day` (partial unique, `isDeleted: false`) |
| `listing_offer_events` | One `published` record per offer; `cancelled` / `reopened` / `deleted` append                                   | `listing_offer_events_one_publication`                    |

Cancel and reopen move the **same** offer between CANCELLED and ACTIVE: they
never create an offer or a day. A deletion (anyone, 2026-12-02) lets go of the
day in its transaction: the day reads as not on sale, and Publish makes a new
offer for it. Every record names its offer, so a count of offers is a count of
`offers`, never of records; the records are the audit trail (who, in which role,
from which status, when).

The merchant's answer for today always beats the schedule. A deactivated bag
publishes nothing. Forbidden: publishing a non-automatic bag without a Yes; a
second offer for the same bag and day; any change after the pickup end;
publishing a `setup_needed` or `inactive` bag or one whose promise does not
match.

### Publication, failure and Retry

- **One `OffersService` method** for Yes, Publish, Retry and the automatic
  sweep: builds the offer from the listing (same checks as `create()`), runs
  `publishGate` as the shop owner, saves it ACTIVE with `listingId` and
  `availabilityDate`, and marks the day `published`, in one transaction.
- Two workers, a double tap or a Retry after success make one offer (claim on
  the day record, unique indexes).
- A refusal (shop not approved, stopped, unpaid; pricing; window over) moves the
  day to `failed` with its own error code, shown in the merchant's language; no
  automatic retry. A technical failure is retried at most 3 times, then
  `failed`.

### Alerts (replaces the email of the earlier plan)

- **Delivery:** Firebase Cloud Messaging to the dashboard in the browser (C14).
  The merchant taps "Allow alerts" once on each phone or computer; the browser's
  token is saved through the existing device-token route.
- **Who receives it:** the shop's owner and its location managers (`users` with
  `assignedEstablishmentId` and role `location_manager`), each in their own
  language. When a manager taps Publish, the manager is the actor (`publishGate`
  accepts a manager of that shop); the sweep acts as the owner.
- **Sound and vibration:** the system's normal notification sound; a strong
  vibration pattern on Android; `requireInteraction` keeps it on screen on
  computers. **Not possible from a website:** a sound louder than the phone's
  volume, or a sound on a phone in silent mode. **iPhone:** only after the
  dashboard is added to the Home Screen (iOS 16.4 or later).
- **Tapping the alert** opens `/merchant/dashboard`, where today's card shows
  one large "Publish 8 bags" button: two taps in all. A Publish button inside
  the notification itself is a later step.
- **Once per bag per day:** the sweep claims `promptSentAt` / `noticeSentAt` on
  the day record before sending. A transient failure is retried at most 3 times
  while the alert is still useful; a permanent one (no device allowed, alerts
  turned off) is not retried. The dashboard shows the same question either way.
- **Triggers:** `DAILY_BAG_PUBLISH_PROMPT`, `DAILY_BAG_AUTO_NOTICE`, translated
  en / fr / ar, each recipient in their own language (corrected 2026-12-05: it
  said the owner's; the code and "Who receives it" were right).
- **Sweep:** every minute (alerts are 20 and 15 minutes before a time chosen to
  the minute), its own cron slot and lock name; the same sweep publishes the
  automatic bags.

### Pause (verified 2026-12-01)

No existing status pauses safely: CANCELLED takes the bag from customers who
booked and is refused while bags are booked (`offers.service.ts:395-405`,
`:1623-1629`); DRAFT hides it from them (`:1405-1407`); SOLD_OUT is reopened by
the stock sync when a booking ends (`offer-stock-status.util.ts:60-67`);
`isActive: false` is not read by order creation (`order.service.ts:2512-2518`).

**So `PAUSED` is a new offer status**, set only through this feature. What
already holds, and what PR 1 must change (corrected 2026-12-01 after the claims
check; the earlier wording read the changes as existing behaviour):

- Holds: no new booking (order creation, admin reservation and `isOrderableNow`
  read only ACTIVE; C15 adds the guard to the reservation write).
- Holds: booked orders are collected, cancelled and expire as before, with no
  cancellation or refund written (`order.service.ts:1634-1645`,
  `orders/utils/offer-inventory.util.ts:36-68`).
- Holds: never reopened by itself (the stock sync moves only ACTIVE and
  SOLD_OUT).
- **Change:** `updateExpiredOffers` (`offers.service.ts:3996-3997`) and
  `ENDS_WITH_ITS_WINDOW` (`offer-status-machine.util.ts:132-137`) list only
  ACTIVE / SOLD_OUT (/ SUSPENDED); PAUSED is added so it ends with its window.
- **Change:** `deactivateEstablishmentOffers` filters ACTIVE and SOLD_OUT
  (`offers.service.ts:4290`); PAUSED is added so a stopped store suspends it.
- **Change:** `publishes()` (`offers.service.ts:487-489`) counts any move to
  ACTIVE from another status; it excludes PAUSED so resume is not a publication.
- **Change:** every other status row allows every status to admins
  (`EVERY_STATUS`, `offer-status-machine.util.ts:45`); PAUSED is removed from
  those rows and refused on the PATCH routes for every actor, admins included.
- **Change:** `confirmSale` (admin reservation, `offers.service.ts:2467`)
  accepts PAUSED, so a reservation held before the pause completes.
- Status machine row in `OFFER_STATUS_RULES`
  (`offer-status-machine.util.ts:57`).
- Shown on the web offer card, tabs and admin labels in PR 2. Mobile: the server
  refuses an order on a paused offer; adding PAUSED to `NOT_ORDERABLE` ships
  with the next AAB.

### Feature switch

`FEATURE_DAILY_AVAILABILITY` (`app-config/feature-flags.ts`), off by default,
gates the routes, the sweep, the alerts and the default-bag release step.

### Web (PR 2)

- **Dashboard home, "Today's bags":** each bag planned today; one large "Publish
  N bags" button on a bag waiting for its Yes; quantity buttons (minus / plus)
  instead of typing; Pause today, Resume, Retry with the reason. Empty, loading
  and error states.
- **"Allow alerts"** card until the browser has allowed them, with the iPhone
  Home Screen hint.
- **Surprise Bags section** (Offers page, above the list): list, create, edit,
  deactivate, reactivate; the default bag shows "Finish your Surprise Bag". The
  form has the value promise, the weekly schedule and the automatic switch (off
  by default, with the line "Only turn this on if you have leftovers every
  day").
- **Create-offer form:** Surprise Bag removed (C16); "Repeat yesterday" and
  reactivation unchanged.
- **PAUSED** labels and actions on offer cards, tabs and admin pages.
- **The one-off form's success message** says "saved as draft", not "published";
  its behaviour does not change.

## Runtime and deployment

- **Node 24.22.3** (released 2026-11-10, security release, same npm, V8 and
  module ABI as 24.22.2; `node:24.22.3-alpine` exists) in its own chore PR
  before PR 1: `.nvmrc`, CI `NODE_VERSION` (`.github/workflows/ci.yml:40`),
  Dockerfile `:37`, `:73`, `:143` (pinned by digest), `CLAUDE.md`. Check 5 of
  `scripts/check-manifest-overrides.mjs` keeps the Dockerfile and `.nvmrc`
  equal. This laptop runs 24.22.1.
- **New web dependency:** the Firebase JS SDK (messaging only), exact version,
  lockfile in the same commit, `check:bundle` for its size.
- **Deployment:** PR 1 is merged only after its tests, the adversarial review
  and `verify:indexes:strict`; `db:migrate:status` read-only against production
  before the deploy; the owner deploys by hand with the flag off.

## Tasks & Acceptance

One PR per session. Tests first, against real MongoDB (HTTP + replica set).

- [x] **PR 0, chore.** Node 24.22.3 everywhere. Accept: `check:lockfile` green;
      the API image builds; backend unit suite green on 24.22.3.
- [x] **Spike S (never merged).** A real web push on the owner's Android phone
      and a computer: vibration, stays on screen, tap opens the dashboard;
      records the service-worker approach and the CSP hosts. Needs P3, P4 of the
      plan. - moved to docs/owner-checklist.md (2026-12-07)
- [x] **PR 1, backend.** Listings and day records; routes (listings CRUD, today,
      publish, change quantity, pause, resume, retry); publication method; the
      one-minute sweep (alerts + automatic publication); `PAUSED`; C15 guard;
      default bag at approval + release step; two triggers en / fr / ar; feature
      flag; shortcuts exclusion; OpenAPI regenerated. Accept, each a named test:
  1. an automatic bag gets its notice at `saleTime - 15` and goes on sale at
     `saleTime` with the scheduled quantity, once;
  2. a non-automatic bag gets its alert at `saleTime - 20`; with no answer,
     nothing goes on sale;
  3. Yes at 19:40 puts the bags on sale at once;
  4. a quantity changed before publication is the one published;
  5. a pause before publication publishes nothing, automatic or not, and sends
     no notice;
  6. a deactivated bag publishes nothing and gets no alert;
  7. a pickup window already ended: no alert, no publication, Publish and Retry
     refused;
  8. a shop not allowed to sell: day `failed` with the reason, no offer;
  9. a double tap, two workers or Retry after success: one offer;
  10. a technical failure is retried at most 3 times, then `failed`;
  11. pause after publication: new orders refused; booked orders collected,
      cancelled and expire as before; no refund or cancellation written; a
      booking that ends does not reopen it; resume restores sale without a new
      publication;
  12. a paused offer expires with its window and is suspended with a stopped
      store;
  13. a change after publication never goes below the booked bags;
  14. a listing without a matching value promise cannot be active or publish;
  15. each alert is sent at most once per bag per day; a permanent failure is
      not retried;
  16. a GET writes nothing;
  17. manual offers, "Repeat yesterday", reactivation and the PATCH status route
      behave as before;
  18. with the flag off, routes refuse and the sweep and release step change
      nothing.
- [x] **PR 2, web.** Today's bags, Allow alerts, service worker, Surprise Bags
      section and form, Surprise Bag removed from the create form, PAUSED
      labels, the draft message, en / fr / ar, CSP update. Accept:
      `check:design`, `registration-chains`, `used-keys`, CSP test,
      `check:bundle` green; an alert received on an Android phone and on a
      computer by hand (both modes); the create form still saves a draft.
      2026-12-05: built and gated; the alert by hand on a phone and a computer
      (this line and Spike S) is the owner's, after the deploy. - moved to
      docs/owner-checklist.md (2026-12-07); the code is built and gated

## Decisions

### 2026-11-30 (owner, requirements doc)

- **Web dashboard is the only merchant interface;** the email is a reminder and
  an entry point.
- **Confirmation by default; automatic publication only when the merchant
  switches it on.** This revises the earlier same-day decision "bags go online
  on the owner's count" (in the former combined file): an automatic bag is the
  merchant's standing confirmation of its schedule quantity. Silence never
  publishes anything.
- **No maximum number of bags.** Replaces the earlier recommendation of 3.
- **No 20:00 constant:** publish time per bag, reminder time per shop.
- **New merchants start with one default Surprise Bag.**
- **No POS, no stock detection in this work.**
- **Dynamic pricing is out of this work** (`dynamic-pricing.md`).

### 2026-11-30 (assistant, from the code read; owner to confirm)

- New collections rather than reusing Offer (C2, C3). Rejected: schedule on the
  establishment (one bag per shop only).
- The day record is written only by a merchant action or the publish sweep (C5
  rule).
- `create()` keeps saving a DRAFT; the dashboard's one-off panel is unchanged.

### 2026-11-30 (owner, answers to the three blocking questions)

- **Original value is required for every Surprise Bag** (C7). Rejected: optional
  (the 40-90 % rule could not be checked).
- **Automatic publication is switched per bag.** Rejected: one switch per shop.
- **The default bag is created when the shop is approved**, plus a release step
  for shops approved before. Rejected: at sign-up, before approval.

### 2026-11-30 (owner, review of the plan)

- Architecture approved in principle: `bag_listings` / `daily_availability`,
  per-bag automatic publication, weekly schedules, listings separate from
  one-off offers. Two PRs. PR 1 is authorized separately.
- Pause must stop new bookings, keep booked orders, never cancel or refund, and
  resume safely; CANCELLED is not a pause unless proven safe; a proper
  non-purchasable state if needed.
- A failed publication shows its reason, has a Retry, and never duplicates or
  retries endlessly.
- The merchant's daily override or pause always beats the schedule.
- `originalPrice` stays required with the 40-90 % rule, stated as the merchant's
  promise about each bag's contents.
- Reminders: never for an ended pickup window; at most once; not silently lost
  after a transient failure.
- PR 2 corrects the one-off panel's "published" message without changing its
  behaviour.
- Node 24.22.3 preferred if compatible, the same locally, in CI and in Docker.
  Nothing deployed before implementation, tests, review and index validation.

### 2026-12-01 (assistant, from the code read for that review)

- **Pause is a new status `PAUSED`**, reachable only through this feature.
  Rejected: CANCELLED and DRAFT (strand booked customers), SOLD_OUT (reopened by
  the stock sync, comeback notices, false "Sold out", sell-out analytics),
  `isActive: false` (order creation does not read it). See Pause.
- **Resume is not a publication** (no new `publishedAt`, no streak count).
- **Reminder retries transient failures only, at most 3, with one idempotency
  key.** This departs from the pickup reminder's never-retry rule
  (`durable-deadlines.md`, Decision 2), whose reason (permanent and transient
  failures reported alike) no longer holds since `NotificationFailure`. The
  pickup reminder is left unchanged.
- **Feature flag, off by default,** so PR 1 can ship without exposure.
- **Node 24.22.3 in its own chore PR**, not inside a feature PR.

### 2026-12-01 (owner, redesign)

- **No email.** Replaced by an alert on the shop's device 20 minutes before the
  sale time (sound, vibration), for bags that ask every day. This reverses the
  2026-11-30 decisions "the email is a reminder and an entry point" and
  "reminder time per shop"; the reminder rules of the plan review (never for an
  ended window, at most once, not silently lost) apply to the alerts.
- **Yes puts the bags on sale at once,** because they are already packed.
  Rejected: waiting for the sale time.
- **The automatic mode stays** (off by default, per bag), and gets an
  informative alert 15 minutes before the sale time so the staff can change or
  pause first.
- **Surprise Bag leaves the create-offer form;** it is set up once and
  scheduled. Manual offers and "reactivate" stay as they are.
- **A specific-items offer holds one item**, chosen from a list that depends on
  the shop type (`offer-item-types.md`).

### 2026-12-01 (assistant, consequences of the redesign)

- **Alerts through Firebase web push,** reusing the backend's Firebase sending
  and the device-token route (C14). Rejected: a merchant mobile app (out of
  scope; the owner's earlier decision), an in-page sound only (works only while
  the tab is open), SMS (no contract).
- **One-minute sweep** for alerts and automatic publication; the reminders
  collection and the per-shop reminder time of the earlier plan are dropped.
- **No "confirmed, waiting for the sale time" state:** Yes publishes at once.

### 2026-12-01 (assistant, independent claims check of this plan)

An agent that had not written the plan checked every claim against the code.
Findings and what changed: the Pause list described PR 1's changes as existing
behaviour (rewritten, see Pause); admins could set PAUSED through PATCH (refused
for every actor); a second way to activate a shop (C5); the push sender's fixed
web block (C17); reactivating a listing-made offer (C18); the admin
reservation's `confirmSale` refused paused offers (accepted); which actor and
language a manager gets (Alerts). Implementation plan:
`merchant-daily-availability.plan.md`.

### 2026-12-01 (owner, implementation brief)

Implementation authorized (local only: no push, no deploy, no production data).
New or changed requirements, in the owner's terms:

- **Shop availability and offer availability are separate.** Pausing an offer
  stops new reservations for it; resuming only while eligible and not expired;
  pausing never freezes expiry; expired and sold-out offers take no reservation;
  stopping the shop stops new reservations across its offers; resuming the shop
  restores only individually eligible, active offers; individually paused offers
  stay paused; admin suspension stays separate from a merchant's pause; admins
  never set the merchant-paused state. The backend enforces every transition and
  purchase restriction.
- **Reservations:** pausing or stopping never deletes, cancels or modifies an
  existing reservation; a sold-out offer must not block confirming stock already
  reserved; no oversell under concurrency; tests for simultaneous reservations,
  cancellation, expiry and confirmation.
- **Every activation path** initializes the default bag, exactly once.
- **Item taxonomy:** canonical category IDs only (no parallel system); shop-type
  suggestions; **multiple items where appropriate**; custom item text; stable
  IDs separate from labels; pricing rules unchanged. This reverses the same
  day's "one item per offer".
- **Browser notifications** for incoming orders: a unique tag per order, a click
  opens that order after an authorization check, valid icons, a permission
  prompt at the right moment, denial and registration failures handled, cleanup
  on unregister; the order list never depends on them.
- **Firebase:** modern web registration (Installation IDs) with Android tokens
  kept; a major firebase-admin upgrade isolated and tested first, with Android
  regression tests; exact pins.
- **Shared shop account:** no new staff, invitation or role system.
- **Node:** verify the 24.x patch against the official releases.
- **PRs:** PR 0 Node; PR 1 backend; PR 2 Firebase + browser notifications; PR 3
  merchant dashboard.

### 2026-12-01 (assistant, reconciliation of that brief with the code)

Verified in code (reports kept in the progress file):

- **Offer pause is a status, `PAUSED`, for any offer**, not only daily bags
  (reverses "reachable only through this feature"). Owner or location manager
  through `PATCH /offers/:id/pause` and `/resume`; refused to admins on every
  route, and as a target of `PATCH /offers/:id/status` and `PATCH /offers/:id`.
  The offer records why: `pause: { scope: 'offer' | 'shop', at, by }`, present
  exactly while the status is PAUSED. Resume: from PAUSED only, window open,
  shop trading and not paused; becomes ACTIVE, or SOLD_OUT when no bag is left
  (derived from stock); not a publication (no `publishedAt`, no streak).
  Rejected: the existing `isActive` hide (refused while bags are booked,
  `offers.service.ts:1818`; shared with admin moderation; not read by order
  creation, `order.service.ts:2512-2518`), SUSPENDED (admin meaning; a merchant
  cannot lift it, `:1610`), CANCELLED (strands bookings).
- **Shop pause is new.** Today a store stops only by admin action or an ended
  trial or subscription (`tradingStop`, `store-trading.util.ts:53`); merchants
  have no stop route or screen, and `acceptsReservations` is an unrelated
  profile flag (default false, never read by orders). Persisted:
  `Establishment.ordersPause: { at, by }`. Pausing moves the shop's ACTIVE and
  SOLD_OUT offers to PAUSED with scope `shop`, because every customer read path
  filters on offer status (discovery `offers.service.ts:983-993`, proximity,
  public store page, the notification engine's `isOrderableNow`). Resuming
  restores only scope-`shop` offers still in their window, by stock;
  scope-`offer` ones stay paused; ones past their window expire. Order creation
  refuses a paused shop (`SHOP_PAUSED`) beside the offer status, and publishing
  is refused while the shop is paused. Resume is refused while the platform has
  stopped the store. Rejected: deriving shop pause in each read path (ten sites,
  easy to miss one).
- **Derived, not stored:** whether an offer can take an order (offer status +
  shop state), available bags
  (`totalQuantity - reservedQuantity - soldQuantity`), expiry before the job
  runs (`judgedStatus`).
- **Reservations:** order creation reserves with one conditional `$inc` per
  offer inside a transaction (`order.service.ts:496-527`), already proven for
  six buyers on the last bag (`order-idempotency.integration.spec.ts:378`). PR 1
  adds `status: ACTIVE, isActive: true` to that write and `isActive: true` to
  the read (a hidden offer is not sold, as `isOrderableNow` already says).
  `confirmSale` (`offers.service.ts:2454`) required ACTIVE and `isActive` since
  the first commit with no stated reason, so stock reserved before the offer
  sold out could never be confirmed; it now accepts every status in which a
  reservation is held (ACTIVE, SOLD_OUT, PAUSED, SUSPENDED, EXPIRED), guarded by
  `reservedQuantity >= quantity`. No stock write after order creation filters on
  offer status (`offer-inventory.util.ts`), so cancellation, expiry, payment
  failure, pickup and delivery keep working on PAUSED offers.
- **Activation paths (every write that makes a shop ACTIVE):**
  `approveEstablishment` (`establishment-management.service.ts:627`),
  `updateEstablishmentStatus` (`:724`), the scheduled reactivation
  (`reactivateOne` `:1846`), `extendTrial` (`:2115`) and `markAsPaid` (`:2222`)
  when they reactivate, and an admin `PATCH /establishments/:id` with a status
  (`establishments.service.ts:578-631`). Creation is always PENDING. Each calls
  one idempotent `ensureDefaultBagListing`; a partial unique index allows one
  default per shop; a release step covers shops activated before; a source-scan
  test fails on a new writer of `EstablishmentStatus.ACTIVE` that is not listed.
- **Categories:** the canonical IDs are the customer app's twelve search values
  (`apps/mobile/src/features/search/constants/filterOptions.ts:67-80`), matched
  exactly by the offer list (`offers.service.ts:994-995`). They move to
  `packages/shared` and the mobile list derives from them. The invented
  `BagCategory` enum of the earlier plan is dropped: a bag listing carries
  canonical `categories`.
- **Day records hold no status copy:** quantity override, `skipped`, `offerId`,
  `failure` and the alert claims; the day's state is derived from them and from
  the published offer's own status.
- **Merchant order alerts:** today `notifyMerchantNewOrder`
  (`order.service.ts:869-968`) pushes only to the owner, in English, under the
  customer trigger ORDER_CONFIRMED, at PENDING_PAYMENT for online orders, with
  no link; merchants have no device registration at all. PR 2 adds a merchant
  trigger, owner + location managers in their own language, sent when the order
  can be prepared (online orders: when paid), tag `order:<id>`, link to
  `/{locale}/merchant/orders/<id>`; the web gets that route (none exists: the
  detail is a drawer, `orders-page.tsx:635`) and `GET /orders/:id` keeps its
  check (`order.service.ts:1016-1033`).
- **Firebase:** `firebase@13.4.0` (`@firebase/messaging@0.13.3`) has `register`
  / `onRegistered` / `onUnregistered` / `unregister` public and `getToken`
  deprecated; sending to an Installation ID needs firebase-admin 14.1.0+;
  installed 13.10.0 (declared `^13.10.0`). PR 2 first moves the backend to
  `firebase-admin@14.5.1` exactly (modular imports only already; `code` stays
  `messaging/<code>`), then stores web Installation IDs apart from FCM tokens
  and sends each with its own target type. Mobile unchanged.

### 2026-12-01 (assistant, while implementing PR 1 T1 and T2)

Three corrections to the reconciliation above, each with its reason; the
reconciliation's text is left as it was.

- **The offer's `pause` record is the last pause, not present exactly while
  PAUSED.** Offer status writes go through `withComebackStamp`, which wraps an
  update in `$set`, so an `$unset` of `pause` there would break the write.
  Readers check `status === PAUSED` before reading `pause` (T1, `68e5b2cc`).
- **A store stop leaves PAUSED offers PAUSED** (reverses "PAUSED is added to
  `deactivateEstablishmentOffers`"). A paused offer already takes no order and
  is not listed, so the stop loses nothing by leaving it; moving it to SUSPENDED
  would take the shop's own decision away, since no path restores a SUSPENDED
  offer when the store trades again and a merchant cannot lift one. Left PAUSED,
  the shop resumes it once the platform lets it trade (resume is refused until
  then). Proven in `shop-pause.integration.spec.ts`.
- **Order creation answers a paused shop with the existing `STORE_NOT_TRADING`**
  ("This shop is not taking orders right now"), not `SHOP_PAUSED`: the customer
  needs no other reason, and `SHOP_PAUSED`'s copy speaks to the shop ("Resume
  taking orders to put an offer on sale"). The shop gets `SHOP_PAUSED` from
  every publish path (`assertCanPublish`, administrators included, and offer
  resume).

Also decided:

- The shop pause lives in a new `AvailabilityModule` (`src/availability/`),
  which imports the offers and establishments modules: the offers module already
  depends on establishments, so the reverse import would be circular. The daily
  bags (T4) join it.
- A shop may pause in any platform state (pending, stopped): it is the shop's
  own flag and blocks nothing the platform has not already blocked. Resume is
  refused until the platform lets it trade (`assertApprovedAndTrading`, read
  inside the resume transaction so a stop written meanwhile conflicts).
- Pausing a paused shop answers 400 `SHOP_ALREADY_PAUSED` and resuming a shop
  not paused 400 `SHOP_NOT_PAUSED`, as `OFFER_STATE_UNCHANGED` /
  `OFFER_NOT_PAUSED` do for one offer. The flag write is a compare-and-set
  inside the transaction, so of two pauses at once exactly one pauses.
- `ordersPause` is not a public field (`PUBLIC_FIELDS`): customers see no pause
  record, only offers no longer on sale. How a paused shop's page reads to
  customers stays the open product question below.

### 2026-12-01 (assistant, PR 1 T3 reservations)

- **`confirmSale` accepts every status that can hold a reservation**
  (`HOLDS_RESERVATIONS`: ACTIVE, SOLD_OUT, PAUSED, SUSPENDED, EXPIRED; typed
  over every status, so a new one must say) and no longer requires `isActive`;
  still guarded by `reservedQuantity >= quantity`. Reproduced first: an
  administrator reserving the last bags sold the offer out, and the confirmation
  was refused (`STOCK_RESERVATION_INVALID`).
- **Order creation reads `isActive: true`.** The parity spec's one deliberate
  difference with `isOrderableNow` is gone; "missing means hidden" is the
  codebase's existing rule (`offers.service.ts`, `assertMayToggle`), and the
  schema defaults the field to true. Three order specs' raw-insert fixtures now
  carry it.
- **No status guard added to the reservation write itself** (reverses C15's
  "adds `status: ACTIVE, isActive: true` to that write"). Inside the order
  transaction the read already filters both, and a change committed after the
  transaction's snapshot makes the reservation write conflict and the retry read
  again (shown by the pause-vs-order race in `shop-pause.integration.spec.ts`).
  The guard could never decide an outcome, so no test could hold it.

### 2026-12-01 (assistant, PR 1 T4a foundations)

- **The listing model is named `BagListing`** (`Offer.listingId` refs it before
  T4b creates it; nothing populates it).
- **"Made by hand" is `listingId: null`**, matching a missing field and a stored
  null alike, in both shortcut queries (`MADE_BY_HAND`). The unique index
  `offers_listing_day` is partial on `listingId: {$type: 'objectId'}`, so a
  stored null is not indexed and never collides.
- **The reactivation refusal comes after the ownership check**: a stranger gets
  `OFFER_NOT_YOURS` and learns nothing about the offer. It applies to
  administrators too, since a new window would keep the old day either way. The
  write itself needs no guard: only creation writes `listingId`.
- **`OFFER_CATEGORY_IDS` is the twelve ids the mobile search chips already
  used**, moved unchanged to `packages/shared`. The mobile chips are a
  `Record<OfferCategoryId, ...>` mapped over it, so an id added in one place
  fails type-check in the other. The label keys stay literal strings, as the key
  checks read them.
- **`FEATURE_DAILY_AVAILABILITY` is declared now and gates nothing yet.** The
  routes, sweep and release step that read it arrive in T4b to T6.

### 2026-12-01 (assistant, PR 1 T4b bag listings)

- **Listings live in `src/availability/`** (`AvailabilityModule`), as the T2
  decision said; the plan's `src/daily-availability/` is not used.
- **Routes:** `GET` and `POST /establishments/:id/bag-listings`;
  `PATCH /bag-listings/:id`, `/deactivate`, `/activate`. No delete: the spec's
  dashboard lists, creates, edits, switches off and on. Owner or the shop's
  location manager only (`EstablishmentsService.assertShopStaffOf`, now shared
  with the shop pause); administrators have no listing route in PR 1.
- **A created listing is complete and active at once.** Only the default bag
  (T5) is ever stored incomplete. Every write derives the status: `inactive`
  stays until switched on; otherwise `active` exactly when `missingSetup` is
  empty.
- **The promise goes with the price.** A request whose original price differs
  from the promised one must send `acceptValuePromise: true`, whatever the
  status (the default bag included); a promise with no price anywhere is
  `OFFER_PRICES_REQUIRED`. A new discounted price keeps the promise.
- **Every write names the revision it judged** (`revision`, compare-and-set, 409
  `DAILY_BAG_CHANGED`). Without it, an edit judged on the old price could
  overwrite a newly promised price and leave an active bag promising another
  value (shown by the interleaving test).
- **The feature switch is checked in the service**, before the shop check, so
  any caller obeys it: 403 `DAILY_BAGS_UNAVAILABLE`.
- **Same rules as offers:** the 40-90 % pricing (`validatedOfferPricing`) and
  the pickup arithmetic, 00:00 as midnight (`pickupMinutes`), moved out of
  `OffersService` in `8a7ec069`. The sale time must be before the pickup end.
- **The answer uses `id`**, the codebase's response convention (the shop pause
  answer's `_id` is the odd one out).
- **No image route yet:** the listing stores `image`, nothing sets it; the
  upload (multipart, as `/offers/:id/images`) is the next T4 step.

### 2026-12-01 (assistant, PR 1 T4c day records and publication)

- **Routes act on today only** (the Tunis day of the request):
  `GET /establishments/:id/bag-listings/today`; `PATCH /bag-listings/:id/today`
  (quantity), `/today/pause`, `/today/resume`; `POST /today/publish`. No date
  parameter, so no "not today" code.
- **Retry is Publish on a failed day**, one route: the same judgment, the same
  write. A publication on a day already on sale answers the day as it is (200,
  the same offer), so a double tap reads as success, not as an error.
- **A day not scheduled can be published**, with the week's number for that day,
  and a quantity set on it makes it `adjusted`: the shop's answer for today
  beats its week (spec, One bag, one day).
- **Derived states:** published, ended, switched_off, setup_needed, paused,
  failed, adjusted, planned, not_scheduled, first that applies wins (`dayPlan`).
  `setup_needed` also covers an active listing whose promise does not match
  (only a write outside the service stores one): it never publishes (acceptance
  14).
- **Once on sale, the day takes no pause, resume or quantity of its own**
  (`DAILY_BAG_ALREADY_PUBLISHED`): the offer's own pause and resume
  (`/offers/:id/pause`) are the one way to pause an offer. The quantity after
  publication is T4c-2 (the offer total, never below the booked bags).
- **What a failure is:** a 4xx with a code from the publication itself (the
  publish gate, the offer's own checks), recorded on the day after the
  transaction rolls back; the day's own refusals (paused, ended, switched off,
  setup) are not failures and write nothing. A failure is cleared by the
  publication that succeeds.
- **One offer per bag per day:** the day is read again inside the transaction
  that saves the offer and marks the day; a publication committed meanwhile
  makes the later write conflict, and its retry finds the day on sale. Proven by
  three publications at once (one offer, three 200s, one streak record).
- **Decisions before publication** are written only to a day with no offer and
  in the state judged; a publication landing between the check and the write
  makes the decision re-judged and refused (interleaving test).
- **The offer:** built by `newOffer`, now shared with `create` (window end after
  start, pricing rule, slots); `availableFrom` is the publication,
  `availableUntil` the pickup end that day (00:00 is midnight); one pickup slot,
  the listing's window; `isPickupToday`; the listing's photo or none; owner as
  `merchantId`; `publishedAt` and the streak as any publication. No
  `cancellationDeadline`: only `create` writes it and nothing reads it (searched
  in backend, web, mobile, shared).
- **Known, not fixed (same on every publish path today):** a shop pause
  committed after the publication read the shop does not see the new offer, so
  the offer stays ACTIVE in a paused shop; order creation still refuses it
  (`STORE_NOT_TRADING`). Closing it needs a write on the establishment inside
  each publication.
- **The failure carries its code, not a sentence:** the dashboard (PR 3) shows
  it in the merchant's language from the code.

### 2026-12-01 (assistant, PR 1 T4c-2 today's number once on sale)

- **Amends the T4c-1 entry above** ("no quantity of its own" once on sale):
  `PATCH /bag-listings/:id/today` on a day on sale now changes the offer's total
  (`OffersService.setListingOfferTotal`), as the design's state machine says
  (published: change quantity -> offer total changes). Pause and resume on a day
  on sale stay refused (`DAILY_BAG_ALREADY_PUBLISHED`).
- **The stock rules `update()` already uses, not new ones:** the status follows
  the total (`statusMovedByTotal` judged by the status machine, then
  `syncSoldOutStatus` in the write's transaction), never below reserved + sold
  (`assertCoversCommitted`, now one function `update()` also calls). The write
  holds the counts it was judged on (`bagsGuard`) and, when the status follows,
  the status; a booking landing meanwhile is judged again on the offer as it is
  (interleaving test: six booked before the write of five, 400, total kept).
- **Unlike `PATCH /offers/:id`, booked bags do not block it** (`update()`
  refuses a merchant while reservations exist): each order holds its own bags,
  and only the number left for others moves. Rejected: sending the shop to the
  offer edit, which would refuse every change on a bag anyone booked, the usual
  state of a bag on sale.
- **Only an offer a listing made** (`listingId` stored) takes a total this way;
  any other reads as `OFFER_NOT_FOUND`, so the route cannot become a way around
  `update()` for an ordinary offer.
- **The day reads the offer's number once on sale**: `quantity` in the view is
  the offer's `totalQuantity`, never the day's stored number, so the dashboard
  cannot show two numbers for one bag.
- **Nothing changes after the pickup ends**, on sale or not
  (`DAILY_BAG_WINDOW_OVER`): `DayPlan.pickupOver` is read from the clock for a
  day on sale too, and checked before every other refusal.

### 2026-12-02 (assistant, engineer note of 2026-12-01: cancel and reopen)

- **No schema rewrite.** The separation the note asks for already exists: a
  reusable bag (`bag_listings`, many per shop), its day (`daily_availability`,
  one per bag per day) and the day's offer (`offers.listingId` +
  `availabilityDate`). Each bag has its own day and offer, so two bags never
  share or overwrite one another (tested: two bags published at once, changed
  and cancelled apart). Two additions only: the `listing_offer_events`
  collection and `Establishment.saleRevision`.
- **Cancelled is a day state, derived from the offer** (`dayPlan(…, offer)`),
  not stored on the day, so the two can never disagree. Cancel stays the offer's
  own status change; no new route.
- **Reopen is the same offer, through `OffersService.updateStatus`**, so it
  keeps every rule a publication of that offer already has: its own window
  (`OFFER_WINDOW_PASSED`, even when the bag's window was moved later), bags left
  (`OFFER_NO_BAGS_LEFT`), the publish gate (`SHOP_PAUSED` and the subscription
  codes), an administrator's suspension (`OFFER_SUSPENDED`), the caches and the
  owner's streak. An expired offer is answered as it is (not reopened).
  Rejected: a second offer for the day (breaks the one-offer rule and the
  counts), and a new reopen write next to `updateStatus` (a second set of the
  same rules to keep in step).
- **Two reopenings at once:** the loser is told `OFFER_CHANGED`, re-reads the
  offer and, finding it on sale, answers the day as it is (as a second
  publication does). Any other change it lost to is thrown.
- **The shop may no longer delete today's offer before its pickup ends**
  (`DAILY_BAG_CANCEL_INSTEAD`): the day keeps that offer (one per bag per day,
  deleted or not), so deleting it would block the bag for the rest of the day.
  Cancel does the same for customers and can be undone. After the pickup ends,
  and for an administrator, deletion works as before. Hand-made offers are
  untouched.
- **Audit records (`listing_offer_events`)**: `published`, `cancelled`,
  `reopened`, each with the offer, bag, shop, day, who, their role, the status
  it left and when; written in the same transaction as the change, so neither
  exists without the other (tested by failing the record, and by a write
  conflict that makes MongoDB run the transaction again: one record). A cancel
  is recorded only while the offer's window is open; a deletion after it ends
  takes nothing off sale. Offers made by hand record nothing. Rejected: an array
  on the offer (unbounded, and the backend rule moves audit data to its own
  collection), and counting records as offers.
- **Shop pause race closed for daily bags**: publication and reopening claim the
  shop in their transaction (`claimForSale`: `$inc saleRevision` where
  `ordersPause` is null). A pause in the same moment write-conflicts with the
  claim, MongoDB runs one of them again, and the second sees the first:
  publication refused with `SHOP_PAUSED` (day `failed`), reopening refused and
  the offer stays cancelled, or, if the publication commits first, the pause
  pauses the new offer. Tested deterministically by running the pause between
  the gate and the write. Hand-made offers keep the race (open question 10).
- **Bookings and stock are unchanged**: a cancel is refused while any bag is
  booked (`OFFER_HAS_RESERVATIONS`), a reopened offer keeps its counts, and six
  bookings at once on three bags left sell exactly three (the rest
  `OFFER_NOT_ACTIVE`, as the last bag sells it out).

### 2026-12-02 (owner, answers to open questions 10, 11 and 12)

- **Admin deletes an offer = remove that publication only.** The day must not
  read published without a live offer, and the shop may publish a replacement
  the same day (one live offer per bag per day still holds). No stale day state
  left behind.
- **Admin cancels an offer = the shop publishes nothing more that local calendar
  day**, whatever the bag or offer; only an administrator lifts it.
- **Offers made by hand get the same pause fix as the daily bags**: a paused
  shop's offer never reads on sale, and what is shown agrees with what an order
  accepts. The backend decides, not the apps.

### 2026-12-02 (assistant, design for those answers)

- **A day points only at a live offer.** Deleting a listing's offer (anyone, any
  time) unsets the day's `offerId` in the deletion's transaction, so the day
  reads planned or adjusted again and Publish makes a new offer.
  `offers_listing_day` covers live offers only (`isDeleted: false` in its
  partial filter); the index exists only on this branch, so it changes in place,
  with no migration. A deletion is recorded (`deleted`).
- **The shop's own deletion of today's offer is allowed again**
  (`DAILY_BAG_CANCEL_INSTEAD` removed): it was refused only because a deleted
  offer held the day, which is no longer true.
- **An administrator does not restore a deleted daily-bag offer**
  (`OFFER_FROM_DAILY_BAG`, the code reactivation already uses): its day may hold
  a replacement, and the shop publishes the day again instead.
- **Admin cancel stops publishing for the shop's day:**
  `Establishment.publishingStop { date, at, by, offerId }`, written in the
  cancel's transaction. A publication (status to ACTIVE, reactivation, a daily
  bag published or reopened) is refused while `date` is today in Tunis
  (`SHOP_PUBLISHING_STOPPED`), at the publish gate and again in the write's
  transaction (the claim), so a publication racing the cancel retries and is
  refused. It ends by itself the next day;
  `DELETE /admin/establishments/:id/publishing-stop` lifts it earlier (audited).
  Rejected: `tradingStop` (a suspension: cancels orders and takes every offer
  off sale), and reading the stop from the audit records (a record is history,
  not a rule, and a publication needs a document to conflict with).
- **Not a publication, so not stopped:** resuming a pause (the offer's own or
  the shop's) brings back what was on sale before; a bag freed by a cancelled
  booking puts a sold-out offer back on sale. A pause still blocks both.
- **Every write that puts an offer on sale claims the shop** (`claimForSale`),
  hand-made or not: status to ACTIVE (`updateStatus`, `update`), `resumeOffer`,
  `reactivateOffer`, a daily bag published or reopened. A stock sync needs no
  claim: a shop pause moves ACTIVE and SOLD_OUT offers to PAUSED, and a sync
  writes only a SOLD_OUT or ACTIVE offer, so the two write the same offer and
  conflict.

### 2026-12-02 (owner, second round)

- **An administrator's cancel stops the shop only when it takes something off
  sale:** the offer was published and its pickup window is still open (accepting
  the assistant's recommendation, "fix those also with the best practice"). A
  draft, an expired offer, or one whose window ended stops nothing.
- **The admin website gets the lift button**, and its list of audit actions is
  fixed (it lacked this action and eight older ones).
- **Admins get their own wording** when a Surprise Bag offer is not restored.
- **The local database is `toofreshtowaste`, like production's Atlas one**, not
  `foodwaste`; the leftover local test databases are deleted. Online payment
  stays off until the owner enables it (the failing Konnect fixture waits).

### 2026-12-02 (assistant, design for that round)

- **Published means ACTIVE, SOLD_OUT, PAUSED or SUSPENDED**
  (`PUBLISHED_STATUSES`), with `windowOpenAt(availableUntil, at)` open: a
  suspended or paused offer inside its window is still a publication an
  administrator chose to end. A window ending exactly at the cancel is over. The
  listing's `cancelled` record keeps its own rule (any status but CANCELLED,
  window open), so the two differ only for a draft or an expired offer inside
  its window (not checked whether a listing's offer can reach either). Rejected:
  stopping on any cancel (stops a shop over a draft nobody saw), and "on sale
  right now" only (a suspended offer would escape).
- **The admin establishment detail carries today's stop**
  (`publishingStop: { at, cancelledOfferId, cancelledOfferTitle, stoppedByEmail } | null`,
  two `$lookup`s in the same read, null for a stop from an earlier day). The web
  panel sits at the top of the detail's Info tab, and lifting asks for a
  confirmation: the stop was someone's deliberate decision. That route still has
  no response DTO, so the web type is a hand mirror (`AdminPublishingStop`); the
  lift's answer is generated.
- **`AdminAction` on the web is the generated API type**, and the labels live in
  one module (`admin-action-label.ts`, a complete `Record` over it) used by the
  dashboard feed and the audit-log page, translated in en / fr / ar. A new
  backend action fails `type-check`, then the label test.
- **`OFFER_RESTORE_DAILY_BAG`** is the admin's refusal on restore;
  `OFFER_FROM_DAILY_BAG` stays the shop's (reactivation). The admin offers page
  showed no refusal at all; it now shows the API's message in a toast.
- **Local database name in one place per layer:** `LOCAL_DATABASE_URL` (backend
  fallback and the hand-run scripts), `MONGO_INITDB_DATABASE` (docker-compose;
  `mongo-init.js` and the smoke script read it).

### 2026-12-02 (owner, third round)

- **Fix the hand-written types and the leftover English** (open question 14): no
  item left for later.
- **The `foodwaste` names stay until launch:** the Docker container keeps
  `foodwaste`; everything moves to `toofreshtowaste` after launch.
  `apps/food-waste-backend/.env` is left as it is (its database is stopped), and
  the old local `foodwaste` database is kept for tests.
- **Konnect:** online payment will use ClicToPay for now; Konnect may be
  removed.

### 2026-12-02 (assistant, design for that round)

- **Konnect stays in this branch; its failing test is fixed.** The test paid an
  amount the price grid no longer has, and the webhook grants nothing on another
  amount (by design); it now pays `subscriptionPrice('standard', 'monthly')`.
  Removing Konnect belongs with the ClicToPay integration, in its own change:
  payments are off, and a removal now would touch payments, the webhook, refunds
  and both apps for no user-visible gain. Rejected: removing it here (outside
  this feature, and nothing replaces it yet).
- **The admin establishment routes are documented**
  (`AdminEstablishment*ResponseDto`, `establishment-management-response.dto.ts`)
  and every one of them is held to `openapi.json` by `assertFetchContract` in
  `admin-establishment-reads.integration.spec.ts`. The web types are the
  generated ones; the hand mirror is gone. Writing the DTOs showed the old
  mirror was wrong, not only unchecked: the API never sent `contactEmail`,
  `rating`, `orderCompletionRate`, `pickupRate` or a stats `averageRating`, and
  the aggregate replaced `ownerId` with the whole user document.
  - Backend: the owner join writes `ownerAccount`, so `ownerId` stays the id and
    `owner` is `{ id, firstName, lastName, email } | null` (null when the
    account is gone); the mapper reads the stored names (`phoneNumber`, GeoJSON
    `[lng, lat]`, `averageRating`, `totalReviews`, the subscription fields);
    stats count sold-out and expired offers and drop the rating (the
    establishment carries it); the overview drops two figures nothing showed
    (`recentApprovals`, `avgApprovalTime`) and the top-rated query that fed
    neither.
  - The activity route and the audit log share one mapper
    (`admin/mappers/audit-log-item.mapper.ts`), so an establishment's activity
    is `AuditLogItemResponseDto[]` like the rest.
  - A nullable object is documented inline (`nullableObject`), because
    `{ nullable, allOf: [$ref] }` fails the contract check on `null`.
- **Labels for fixed sets are one module each, over the generated type:**
  `establishment-type-label.ts` (all 18 types, labels copied from the sign-up
  and settings wording) and `useAuditTargetTypeLabel` beside the action labels.
  The type filter offers every type, not 8.
- **Relative times use `fmt.relative`** (the locale's own words) on the
  establishments page and the audit log; the last-activity colour keeps its day
  buckets. The audit-log export now says when it fails (it failed in silence).
- **Moderators no longer see Users and Establishments** in the admin navigation:
  both API areas are admin-only.
- Test fixtures build an establishment from one shared builder
  (`test-support/admin-establishment-fixtures.ts`) with every field the API
  always sends.

### 2026-12-02 (owner, fourth round): moderator dashboard, fewer taps for admins

Owner: "doe the 3 less work for admin u said about ... for the moderator search
what the moderator should have then implement it". Answers open question 15.

- **A moderator gets a dashboard of their own queues**
  (`admin/dashboard/moderator-dashboard.tsx`): reports, reviews to approve,
  flagged reviews, post links to check, support tickets. Each tile opens that
  queue (`?tab=flagged`, `?view=socialPosts`), and every request is one the API
  opens to a moderator. The report tile says how many are assigned to them
  (`assignedToMe`). Research basis: moderators get a task-scoped role, separate
  from administrators (least privilege), and work queues oldest first. The admin
  dashboard is unchanged for admins. Rejected: hiding the admin-only tiles from
  the admin dashboard for a moderator (it would still be an admin page with
  holes, and their real queues, reviews and post links, were not on it at all).
- **Counts are the list's own total** (`meta.total` of a one-row page), and a
  list without its total reads "Couldn't load", never 0: a missing total would
  otherwise say an unchecked queue is empty.
- **One-tap "+30 days"** on a trial's subscription box, same payload as the
  dialog (`extendByDays`, `sendNotification: true`). Only on a `trial` plan: on
  a `suspended` one the extension also restarts the shop (`subscriptionStatus`
  back to `trial`), which deserves the dialog and its note. Both paths now say
  the result in a toast; a refusal stays until dismissed (it said nothing).
- **The shop's email, its phone and the owner's email are links** (`mailto:`,
  `tel:` with digits and `+` only).
- The third idea given earlier (approve from the pending card) already existed:
  the pending cards carry Approve and Reject. The suggestion was wrong.
- **One Suspense fallback for the admin pages that read the URL**
  (`components/dashboard/admin/admin-page-fallback.tsx`): six pages carried the
  same 12 lines; all eight now use the component.

### 2026-12-02 (owner, fifth round): the merchant is told about a trial extension

Owner: "fix it use best practice" (open question 16).

- **`TrialExpiryListener` emails the owner** when an admin extends the trial and
  kept "notify the merchant" on (`ExtendTrialDto.sendNotification`, default
  true; only an explicit `false` stays silent). The service already published
  `establishment.trial.extended` after the save and the audit; nothing listened.
  The event now carries the admin's choice (`notifyOwner`). Rejected: sending
  from `EstablishmentManagementService` the way approval does (the trial notices
  all live in the listener, and the event existed for this).
- **Email only, like the other trial notices**, in the owner's language
  (`trialExtendedCopy`), with the new end on the day the trial banner and the
  expiring-soon notice print. It says nothing of selling again: an admin's stop
  in force may still hold the store. A new trigger,
  `establishment_trial_extended`, filed under admin notices and an account
  notice (a merchant who turned email off still gets it, as with the other trial
  notices). Rejected: push (the merchant's bell on the web lists new orders
  only, and the other trial notices are email).
- **One name per store-plan event** (`STORE_PLAN_EVENTS`): the scan, the service
  and the listener read it, so emitter and listener cannot drift.
- `openapi.json` lists every trigger in four places; a spec now holds each list
  to `NotificationTrigger` (`preferences-openapi.spec.ts`), so a trigger added
  without regenerating fails.

### 2026-12-02 (owner, sixth round): publish now or save a draft; the server's reason everywhere

Owner: "if he want to create offer directly he create it and it immediately
pushed to the app and if he want to save it as draft he can", "we should always
show the server's real reason when any error happen", "use any library for error
like effect only if needed".

- **The create form has both "Publish now" and "Save as draft"** (answers open
  question 17). This reverses "the one-off form's success message says 'saved as
  draft'; its behaviour does not change" (Web, PR 2). `POST /offers` takes
  `publish` (default false, so every existing caller still gets a draft); true
  passes `publishGate` before anything is written and saves the offer on sale
  with the sale claim in one transaction, exactly as Publish Now. Rejected: the
  web sending `POST /offers` then `PATCH /offers/:id/status` (two requests for
  one intent, a draft left behind on a refusal).
- **Scheduled publication stays Surprise Bags only** (`bag_listings` publish
  `OfferType.SURPRISE_BAG`, `publishFromListing`); a Specific Item or Meal Deal
  is always made by hand.
- **Every failure on the website shows the server's reason and its reference**
  ("Reference: ERR-...", the `errorId` the API logs each failure under):
  `useFailureCopy` (`apps/web/src/lib/use-failure-copy.ts`); a translated
  fallback only when no answer came. Rejected: Effect or another error library;
  the API already answers `{ code, message, errorId }` and `readApiError`
  (`packages/shared`) parses it, so a library would add weight and nothing the
  reader sees.
- **Less work, accepted for later stages:** the default bag (T5) is filled from
  the shop's most-used offer made by hand (name, price, pickup hours), so
  finishing it is one confirm; "Repeat yesterday" suggests a daily bag when the
  same offer comes back day after day (PR 3). Owner's "2 and 3" to confirm.
- **Not merged:** PR 1 still lacks T5 to T8 (plan file), and the merchant
  screens are PR 3.

### 2026-12-02 (assistant, PR 1 T5: the default bag at every activation)

- **Six activation writes, verified in the code:** `approveEstablishment`,
  `updateEstablishmentStatus` (a status from the request), `reactivateOne` (the
  sweep), `extendTrial` and `markAsPaid`
  (`establishment-management.service.ts`), and an admin
  `PATCH /establishments/:id` (`EstablishmentsService.update`, a status from the
  request). `activation-paths.spec.ts` parses `src/` and fails on a write of the
  literal `EstablishmentStatus.ACTIVE` outside the four literal writers, or a
  listed writer that does not call `ensureDefaultBagListing`; the two dynamic
  writers are listed by hand.
- **One implementation, `ensureDefaultBag`** (native driver), used by
  `DefaultBagListingService` and the release step `default-bag-listings`. Its
  own `DefaultBagListingModule` (two collections, no other module) so the
  establishments and admin modules import it without a cycle
  (`AvailabilityModule` already imports `EstablishmentsModule`). Rejected: a
  domain event (`EventBusService.emit` does not await listeners, so the bag
  would be created after the response or lost on a crash).
- **Called after the write, never failing it**
  (`ensureDefaultBagListingSafely`): the activation is saved first; a failed bag
  is logged and the release step creates it on the next deploy. Called whenever
  the write leaves the shop ACTIVE (a trial extension of a shop already active
  included): idempotent, the same as the release step.
- **Most-used offer:** offers with no `listingId`, not deleted, past a draft,
  grouped by title; most uses wins, a tie goes to the one used last; the newest
  offer of that title gives name, description, price, first pickup slot and
  canonical categories, each copied only when the listing's rules accept it. Any
  offer type counts. Never the value promise, sale time or schedule, so the bag
  stays `setup_needed`.
- **Release step:** builds `bag_listings_one_default_per_shop` first (same
  constant as the schema), walks ACTIVE, non-deleted shops with no default bag
  by `_id` in batches of 200, logs only while the flag is off.
- **Gaps closed in the same batch (2026-12-03):** the `daily-bags` file failed
  as a whole (a frozen clock made Mongoose read its connection as disconnected
  and buffer every command): its connection is unbuffered. `POST /offers`
  documents its body (`CreatedOfferDto`) and its spec holds it to
  `openapi.json`. `viewerOf` builds the offer actor once. `mutate:changed`
  prints only the survivors of the files it mutated, and `STRYKER_DB_SPECS`
  names the one spec a DB mutation run uses.

### 2026-12-03 (assistant, PR 1 T7: what an offer holds)

- **Items are the canonical categories, plus `other`** (`OFFER_ITEM_IDS` in
  `packages/shared`): the owner's brief says "canonical category IDs only (no
  parallel system)", "multiple items", "custom item text", "stable IDs separate
  from labels". An offer takes 1 to 20 `items`; only `other` carries a name
  (2-60 characters, trimmed), and it must. Its `categories` are set from its
  items (each once, in order, never `other`), on create and on PATCH; an offer
  without items keeps its categories as sent. One rule, `OfferItemSchema`, read
  by the backend validator and the forms.
- **Client `categories` must be canonical** (400 otherwise). No current client
  sends any (the web create form does not; mobile does not create offers), so
  nothing that works today is refused.
- **Shop type orders suggestions, it never refuses an item.** The brief says
  "shop-type suggestions"; the plan's T7 line "an item outside the shop type
  400" contradicts it, and the brief is the owner's. The suggestion order
  belongs to the item picker (PR 3). Rejected: a hand-made table of which shop
  types may sell which items, which no source defines.
- **Not changed:** pricing rules; daily bags (their listing has its own
  categories); reactivation keeps the same offer, so its items.

### 2026-12-04 (assistant, T8: the four review lenses and one fix wave)

The four lenses (`.claude/rules/adversarial-review.md`) ran as separate agents
over `c440b74a^..feat/merchant-availability-backend` and the dashboard branch:
15 edge cases, 2 deletion findings, 6 falsified claims, 6 verification gaps. All
were fixed, then every "noticed" item the fixers reported, in commits
`b5c3cca8`, `050c69eb`, `e6afc999`, `c27e512c` (backend) and the dashboard
branch commits after `16a2c9f3`.

- **The server says what may be done; the web never re-derives it.**
  `DailyBagDto.actions` (publish, quantity, pause, resume, pauseSale,
  resumeSale) is worked out by the same functions as each route;
  `MyEstablishmentDto.ordersState` (block, paused, pausedAt, publishingStopped,
  canPause, canResume) by the pause and resume routes' own rules. Rejected:
  keeping the web's copies of `dayRefusal`, `assertMayPause` and
  `storeStopCode`, which the claims lens found had already drifted (buttons
  shown after the pickup ended).
- **An automatic sale needs an ACTIVE owner** (`DAILY_BAG_OWNER_INACTIVE`, no
  try spent); **an alert nobody can receive is not counted as sent** (claim
  kept, `reached: []`, warning logged); **a pickup end is judged at write
  time**; **a deleted offer lets go of its day** (decision 11 made true).
- **A day's failure code is one of `DAY_FAILURE_CODES`** (`packages/shared`),
  enforced by the schema enum on every failure write (`runValidators`).
- **my-establishment and PATCH answer a documented shape**
  (`toMyEstablishment`), never the raw document; `publicSlug` is sent only when
  the shop has a public page. An owner's shop list is no longer cut at 20 (only
  a merchant without an organization is held to one shop).
- **Whole-API contract:** `test/contract/openapi-document-sync.spec.ts` builds
  the document from every controller and fails on any difference from
  `openapi.json`; a nullable enum must list null. Round 2's "3 drifted
  operations" was wrong (a partial build); recorded as corrected.
- **Owner 2026-12-04:** no em dash on screen; the empty-value mark is `-`
  (`MISSING_VALUE`, a test holds it). The shop description limit stays as it is:
  500 on the server, 280 on the page.
- **Clearing a field:** a cleared website is sent as null and removed;
  description and phone stay required.

### 2026-12-05 (PR 2b, browser alerts)

- **One device list, not a second one for browsers.** A browser's Firebase
  Installation ID is stored in `deviceTokens` like a phone token, and the sender
  reads `deviceState.platform`: `web` is sent as `fid`, everything else as
  `token`. This replaces "stores web Installation IDs apart from FCM tokens"
  (2026-12-01): a second list would repeat the cap, the move to the latest
  owner, the pruning of dead devices and the engine's device targeting, and no
  browser was ever registered before, so nothing stored needs telling apart.
- **The service worker loads the Firebase SDK from gstatic at 13.4.0**, the same
  version as the page's package, with the config in its own URL: a static file
  in `public/` cannot read build-time variables, and a bundled worker needs a
  build step the web app does not have. CSP allows exactly that path.
- **No badge icon** until a monochrome one exists: the old paths did not exist,
  and a colour icon shows as a white square on Android.
- **Lockfile (pnpm 10.17):** both dependency commits keep master's 80 `libc`
  lines and its eslint and babel peer contexts; the firebase commit lets jest
  and webpack see ts-node and `@swc/core` as optional peers, which any pnpm
  10.17 install resolves (frozen install and audit pass).
- **The merchant new-order alert left `notifyMerchantNewOrder`** (the
  reconciliation of 2026-12-01 describes the old one).
  `MerchantOrderAlertService` listens to `order.preparable`: emitted at creation
  unless the order waits for payment, and by the webhook that wins the paid
  transaction, after it commits. It tells the owner and every active location
  manager (the old code found one), by websocket and by a queued push under its
  own trigger `merchant_new_order` (the ORDER_UPDATES preference), each in their
  language, tag `order-<id>`, link to `/{locale}/merchant/orders/<id>`. The push
  no longer carries the pickup code (a lock screen shows it); the websocket
  keeps it for the dashboard, and still sends `pricing.subtotal` only
  (merchant-earnings). The websocket event now also waits for payment.
- **Foreground alerts are shown by the service worker,** not by `onMessage`: the
  SDK's foreground message drops tag, requireInteraction and vibrate, and runs
  only in a tab that loaded Firebase. A click opens the alert's link in a new
  tab, or focuses a tab already on it; it never navigates another tab away from
  unsaved work.
- **Owner 2026-12-05:** once everything is done, merge the branches and delete
  each after its merge succeeds; dynamic pricing comes next.

### 2026-12-05 (assistant, review wave on PR 2b)

- **The shop hears of every open order except one waiting for payment**
  (`SHOP_ALERT_ORDER_STATUSES`, derived from `OPEN_ORDER_STATUSES`): a driver
  can take a delivery order between the emit and the read, and the alert must
  still go. Drivers keep the narrow `PREPARABLE_ORDER_STATUSES`.
- **Who hears of a new order:** the owner unless the account is closed
  (`DELETED`, `ANONYMIZED`; users start `PENDING`), managers only while `ACTIVE`
  (`newOrderStaffFilter`). `activeShopStaffFilter` stays for the daily-bag and
  review alerts. Rejected: changing the shared filter.
- **Phone tag:** `options.tag ?? payload.tag` (Android tag and APNs collapse
  id), so a retried alert replaces itself instead of stacking. The fixed webpush
  block on phone messages (icons that did not exist) is removed.
- **firebase-admin wire spec:** the real 14.5.1 `validateMessage` and the
  `installation-id-not-registered` mapping run over a stubbed request, so a
  version bump that changes either fails a test.
- **Browser sign-out:** the release no longer depends on `onUnregistered`; the
  post cache is keyed by user, FID and permission and cleared when the session
  ends; a permission blocked on load, at the prompt or while open is reported,
  and a late registration never has the last word. A full reload re-posts a
  blocked browser once (idempotent upsert); rejected: a cookie marker holding
  the FID.
- **Metro worktree block list** (`5c6d2788`): only this checkout's own worktree
  folders are blocked, so Metro and its tests run inside a worktree.

## Open questions

**Blocking:** none for PR 0 and PR 1 (authorized 2026-12-01).

**Answered (owner, implementation brief 2026-12-01, section 7):** web token API.
The web registers Installation IDs (`register()` / `onRegistered()`), Android
keeps its FCM tokens, and the firebase-admin major upgrade lands first in its
own tested change (PR 2a). The version floor is 14.1.0 (its release notes:
"Enable `fid` and deprecate `token` for Send API"), not 14.2.0 as this question
said; PR 2a pins 14.5.1.

**Non-blocking:**

0. **A paused shop's page, as customers see it (product, for PR 3):** today its
   offers simply leave every list and the shop card says nothing. A line such as
   "Not taking orders right now" needs the public card to carry a yes/no (never
   who paused or when).
1. **Proposed simplifications (2026-12-01), not yet approved:** S1 publish and
   mark the day in one transaction with no separate `publishing` state; S4
   category on the listing only (applied above); S5 retire `isRecurring` in a
   later cleanup (applied above).
2. A "Publish" button inside the notification itself (one tap instead of two):
   later step.
3. A sound louder than the phone's volume needs a native merchant app with an
   alarm-type channel: a later decision.
4. Overnight pickup windows: not in v1.
5. **Noticed, not in scope (code read, not reproduced):** an offer an
   administrator hides (`isActive: false`, `offers.service.ts:3945-3951`) keeps
   its ACTIVE status, and order creation does not read `isActive`
   (`order.service.ts:2512-2518`). **Fixed (verified in code 2026-12-03):**
   order creation reads only `isActive: true` offers (`order.service.ts:2525`)
   and `isOrderable` requires it (`offers/utils/orderable.util.ts:95`).
6. Mobile: add PAUSED to `NOT_ORDERABLE`
   (`apps/mobile/src/features/orders/utils/offerStock.ts:24-28`) in the next
   mobile release. **Fixed (verified 2026-12-03):** `offerStock.ts:28` lists
   `OfferStatus.PAUSED`.
7. The admin offer labels have no `suspended` key either: a one-line follow-up.
   **Fixed 2026-12-03** (`4b75806b`): paused and suspended offers have their own
   label and tab, with Pause and Resume.
8. **Noticed, not in scope:** `confirmSale` also refuses a SOLD_OUT offer
   (`offers.service.ts:2467`), so an admin reservation on a sold-out offer
   cannot be confirmed; `firebase-admin` is declared `^13.10.0` (backend
   `package.json:131`), not an exact pin. **Fixed (verified 2026-12-03):**
   `confirmSale` accepts every status that holds reservations
   (`HOLDS_RESERVATIONS`, `offers.service.ts:3318`); firebase-admin is pinned
   exactly at 14.5.1 on `chore/firebase-admin-14` (`800ea3ec`).
9. **Answered (engineer note 2026-12-01, implemented 2026-12-02):** a day whose
   offer the shop cancelled reads `cancelled`, and Publish puts that same offer
   back on sale while its window is open (no second offer). Its number still
   changes the cancelled offer's total. See the 2026-12-02 decision.
10. **Answered (owner 2026-12-02):** offers made by hand claim the shop like
    daily bags. See the 2026-12-02 decisions.
11. **Answered (owner 2026-12-02):** a deletion lets go of the day; the shop may
    publish a replacement.
12. **Answered (owner 2026-12-02):** an administrator's cancel stops the shop's
    publications for that day; only an administrator lifts it.
13. **Answered (owner 2026-12-02, second round):** only a cancel of a published
    offer still in its window stops the shop.
14. **Noticed, not in scope:** `GET /admin/establishments/:id` has no response
    DTO, so the web's `AdminEstablishment` is a hand mirror nothing compares
    with the backend (not checked field by field here); the detail sheet has
    English text outside the locale files ("Info", "Subscription", "Mark as
    Paid"); the audit-log drawer too ("Event Info", "Target ID"); the admin
    navigation lists Establishments for moderators, while every
    `admin/establishments` route is admin-only (`AdminOnlyGuard`). **Fixed
    (owner 2026-12-02, third round):** see that round's decisions.
15. **Noticed, not in scope (code read, not reproduced in a browser):** the
    admin dashboard (`admin/dashboard/page.tsx`) is the moderator's dashboard
    too, and 7 of its requests are admin-only on the API (platform analytics,
    anomalies, recent activity, commission summary, order stats, establishment
    search twice, real-time metrics), so a moderator gets refusals where those
    tiles are. Only support-ticket and report stats are open to them. Fixing it
    needs a product call: what a moderator's dashboard shows (proposed: their
    two queues, reports and tickets). No moderator account exists yet.
    **Answered (owner 2026-12-02, fourth round):** a dashboard of the
    moderator's five queues; see that round's decisions.
16. **Noticed, not in scope (code read, not reproduced):** extending a trial
    never tells the merchant. `extendTrial` emits `establishment.trial.extended`
    and nothing listens to it, so `sendNotification: true` (the dialog's
    default, and the one-tap button's) sends nothing. **Fixed (owner 2026-12-02,
    fifth round):** see that round's decisions.
17. **Noticed, not in scope (code read on master and this branch, not reproduced
    in a browser):** the web create panel says an offer is live when it is a
    draft. `surprise-bag-panel.tsx` shows "Live on the app the moment you hit
    publish" and, on success, "{count} bags published successfully!"
    (`en.json:1356`, `:1410`), but `POST /offers` sends no status and
    `OffersService.create` saves the schema default, `DRAFT`
    (`offer.schema.ts:104`), so the offer reaches customers only after "Publish
    Now" on the Offers page. Production behaves the same today. Also: the panel
    replaces every server refusal with "Publishing failed. Please try again."
    (`surprise-bag-panel.tsx:453`), and `offer-card.tsx:76` shows a `paused`
    offer as a Draft with no buttons. Needs a product call: publish on create
    (through `publishGate`) or say "saved as a draft". **Answered (owner
    2026-12-02, sixth round):** both; see that round's decisions.
18. **Owner call:** should description and phone number be clearable? Both are
    `required: true` on the schema, so today they refuse null and ''.
19. **Noticed, not in scope (code read, not reproduced; next session, red test
    first):** PATCH with photos sets `images = body.images + new`, so existing
    photos are dropped unless resent; PATCH `legalDocuments` replaces the whole
    subdocument; `googlePlaceId` is editable through PATCH without create's
    `LOCATION_ALREADY_REGISTERED` check; `UpdateUserDto` and `UpdateOfferDto`
    use the mapped-types `PartialType`, so their bodies may be undocumented.
20. **Design debt (DESIGN.md §20 governance, owner):** values with no token,
    left as they are: welcome header `min-w-[280px]`, `text-[11px]` (language
    button), tints `/[0.04]` `/[0.06]` `/[0.08]`, dropdown `min-w-[72px]`
    `top-[50px]`; `rgba(30,68,72,x)` literals in `community/page.tsx`,
    `trend-chart-plot.tsx` and the partner-kit `PrintButton`.
21. **Mobile:** sweep the em dash from the app's on-screen text, as the web did.
22. **Noticed, not in scope (web, code read):** a cleared email is sent as
    undefined, so the server keeps the old one; the header Search and
    Notifications buttons do nothing (no onClick, no `type="button"`);
    `useMyEstablishment` caches the first shop and ignores
    `activeEstablishmentId`.
23. **Still to do:** PR 2b browser alerts (needs the Firebase web config and
    VAPID key), the real-phone push test, mobile `check:release-bundle` in the
    main checkout, merge and deploy approval, `FEATURE_DAILY_AVAILABILITY` on.
    2026-12-05: PR 2b is built (`331a4d48`, `e19407fc`); the rest stands.
24. **Noticed, not in scope (2026-12-05, code read):** every push in
    `driver-notifications.service.ts` (the nearby-driver one and the customer's
    delivery updates) is written in English whatever the reader's language.
    Needs en / fr / ar copy through `notification-copy.ts`, like the merchant
    alerts.
25. **Lighter merchant pages (2026-12-05, bundle report):** `SubscriptionModal`
    (8.9 KB) loads on every merchant page through `TrialStatusBanner` but opens
    only on a tap; `use-merchant-dashboard.ts` (13.9 KB) is in the merchant
    shell for `useMyEstablishment` alone. Both could leave the shell; the modal
    needs a read-ahead so its first open does not wait.
26. **Web env template:** `apps/web/.env.example` does not list the six
    `NEXT_PUBLIC_FIREBASE_*` names (left alone: the owner's rule on .env files).
27. **Owner decision (2026-12-05, code read):** a shop whose owner is `PENDING`,
    `SUSPENDED` or `BLOCKED` stays on sale: `OrdersService.create` never reads
    the owner's status, and suspend / block cancels only the user's own orders
    as a customer. The new-order alert still reaches such an owner (and the
    active managers) so booked food is not lost. Should a suspended or blocked
    owner's shop stop taking orders?

## Sources

- Code: every `path:line` above, read on 2026-11-30 and 2026-12-01.
- Owner's requirements doc, plan review (2026-11-30) and redesign (2026-12-01).
- Node releases: https://nodejs.org/dist/index.json (read 2026-12-01).
- Firebase Cloud Messaging for the web:
  https://firebase.google.com/docs/cloud-messaging/js/client (to read before PR
  2).
- Web notifications and iOS Home Screen web apps:
  https://developer.mozilla.org/en-US/docs/Web/API/Notification and
  https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ (to
  read before PR 2).

## Owner answers 2026-12-04 (follow-up wave)

- **Q18:** description and phone stay required. Nothing to change.
- **Less-work idea 3: build it.** When the same offer made by hand comes back
  day after day, the dashboard suggests turning it into a daily bag (one tap,
  prefilled).
- **C16: do it now.** The Surprise Bags section exists, so the one-off form
  drops Surprise Bag and opens on Specific items.
- **Shop type only suggests:** confirmed, nothing to do.
- **Q19 (shop save):** fix photos dropped, legal documents replaced, place id
  editable without the sign-up check; red test first, best practice.
- **Q20 (design debt):** no new values; map each onto the closest existing
  DESIGN.md token.
- **Q21:** sweep the em dash from the mobile app's on-screen text.
- **Q22:** the shop contact email clears like the website (the login email is
  separate and stays required); the header bell becomes a real notifications
  list with an unread count; the header search is removed (Offers and Orders
  have their own); the dashboard reads the shop the owner selected.

### Tasks

- [x] Backend: Q19 three save bugs, red first on real MongoDB
- [x] Backend: shop email clearable (null removes it), like website
- [x] Backend: daily-bag suggestion (idea 3), server-computed, dismissible
- [x] Web: C16; idea 3 card; bell list; search removed; selected shop; email
      clear; Q20 tokens
- [x] Mobile: em dash sweep (Q21), with a test that keeps it out
- [x] Gates: backend related + test:db:local, web full jest + check:design,
      mobile test + type-check
