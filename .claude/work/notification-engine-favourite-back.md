---
status: in-progress
scope: cross-app
gate: >-
  See "## Gate": one Git Bash chain under `set -euo pipefail` (never PowerShell
  `;`), then the database, mutation, review and Android device steps listed
  there.
---

# Notification engine, and "a saved offer is back" as its first message

## Intent

Every notification the platform sends should be one the user is glad to get:
built only from facts re-read at send time, relevant to that person, worded to
the five REACT rules, sent at a decent hour and never more often than a cap
allows, opening the exact screen it talks about, and measured.

Build that as **one central engine**. It is the only path for every message type
built from now on, and for each existing type once that type is migrated in its
own later PR. This PR ships the engine with exactly one message type,
`favorite_back`: when an offer a user saved ends (sold out, or its time ran out)
and can be ordered again, tell the people who saved it, in fair waves sized to
the bags actually left.

The owner's words "your favourite is back" name the trigger, not the text: the
engine writes the copy from the offer's real facts.

## Scope and migration boundary

The ~25 existing message types keep the legacy path
(`NotificationService.queueNotification` -> Bull `send-notification` ->
`PushNotificationService`) in this PR. None of them is migrated, silently or
otherwise: the engine catalogue is asserted to hold exactly `['favorite_back']`,
so migrating a type means editing that test in the PR that migrates it.

| Behaviour in this PR                                                             | Legacy types                                                                                                                                                               | `favorite_back` |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Push to every stored device (at most 10) instead of the first                    | **Yes** (shared sender). Success = at least one device accepted; failure only when every device failed, so the legacy Bull retry (5 attempts) still covers a total failure | Yes             |
| Device tokens capped at the 10 most recent on registration                       | **Yes** (shared registration)                                                                                                                                              | Yes             |
| Registration accepts an optional `osPermission` per device                       | **Yes**, additive; legacy sends ignore it                                                                                                                                  | Read            |
| Erasure deletes the user's engine rows; closure keeps consent for a restore      | **Yes** (the notifications `admin.user.deleted` listener)                                                                                                                  | Yes             |
| The Settings favourite switch writes consent and `channels.offers.push` together | No visible change: no legacy sender reads `channels.offers.push` (verified)                                                                                                | Read            |
| REACT composer and runtime guard, en / fr / ar copy                              | No                                                                                                                                                                         | Yes             |
| Explicit consent, quiet hours, caps, send key, state machine, leases             | No                                                                                                                                                                         | Yes             |
| Android "Offers" channel, `tag` / `apns-collapse-id` = `sendId`                  | No (legacy keeps `channelId: 'food_waste_notifications'`, which falls back to the manifest default)                                                                        | Yes             |
| Outcome tracking, stats, A/B, holdout                                            | No (legacy `notifications` records and their 30-day TTL unchanged)                                                                                                         | Yes             |

## Constraints

- **REACT** (owner, 2026-10-29), every message must pass all five:
  - **R Relevance** - sent only to people the fact concerns.
  - **E Eye-catching** - the deciding words first; fits a lock screen.
  - **A Appealing value** - the concrete, current gain.
  - **C Clear action** - one tap opens the exact screen.
  - **T Truthful urgency** - scarcity or time pressure only when a current,
    verified fact stands behind it, with the real number.
- **Apple App Store Review Guideline 4.5.4**: promotional push "should not be
  used for promotions or direct marketing purposes unless customers have
  explicitly opted in to receive them via consent language displayed in your
  app's UI, and you provide a method in your app for a user to opt out"
  (https://developer.apple.com/app-store/review/guidelines/#push-notifications).
  4.5.3 forbids unsolicited messages.
- Deadlines live in MongoDB; queues only make them punctual: every delayed job
  has a catch-up sweep (`.claude/rules/domain.md`). A frequent `@Cron` takes a
  slot in `common/constants/cron-schedule.constant.ts`.
- PM2 cluster mode: concurrent workers race; unique indexes plus E11000 as the
  losing worker's normal path (`.claude/rules/backend-architecture.md`).
- The Tunis day decides "today / tomorrow" (the offer cards' rule,
  `apps/mobile/src/utils/pickupDay.ts`).
- The admin changes settings, never safety invariants (see "Invariants and
  settings").
- No technical text reaches a user; en / fr / ar together; Arabic is RTL.
- Real MongoDB tests over a replica set, red on the unpatched code first.
- No new dependency (`firebase-admin` has `sendEachForMulticast`; Node 24 has
  `Intl.Segmenter`).
- Release scope: **Android only** (see "Release scope").

## Current state (rechecked in code 2026-10-29; re-verify before building on it)

Backend paths are under `apps/food-waste-backend/src`.

Ordering and offers:

- An order can be placed for an offer when (`orders/order.service.ts`)
  `findActiveOffersForOrder` (`:2303-2325`) finds it with `status: ACTIVE`, the
  order's establishment, and `availableFrom <= pickupDate <= availableUntil`,
  and `validateAndBuildOrderItems` (`:2327-2405`) finds `now <= availableUntil`,
  enough bags, the chosen slot among `pickupTimeSlots`, and slot capacity
  (`currentOrders < maxOrders` when `maxOrders` is set). Ordering ahead of a
  later pickup is allowed. Order creation checks neither `isActive` nor the
  establishment's status; public offer queries match `isActive: true`
  (`offers/offers.service.ts:550, 568, 876, 939`). The slot is never checked
  against the clock: the app sends
  `pickupDate = max(now + 2 min, availableFrom)`
  (`apps/mobile/src/features/orders/screens/CheckoutScreen.tsx:451`) and the DTO
  requires it in the future and within 30 days
  (`orders/dto/create-order.dto.ts:131-134`).
- Stock-driven status moves go through `syncSoldOutStatus` / `stockStatusTarget`
  (`offers/utils/offer-stock-status.util.ts:21-55`), one
  `findByIdAndUpdate(_id, { status })` per crossing, inside the caller's
  session. Callers: order `create` (`order.service.ts:470`),
  `releaseReservation` (`orders/utils/offer-inventory.util.ts:52-69`: cancel,
  `updateExpiredOrders`, `cancelForAccountClosure`, `UnpaidOrderService.close`,
  `DriverCashService.settleFailedStock`, `adminCancelOrder`),
  `OffersService.update` quantity change, `reserveQuantity`,
  `cancelReservation`.
- The offer `pre('save')` hook also flips SOLD_OUT -> ACTIVE (and ACTIVE ->
  SOLD_OUT, -> EXPIRED) on a `save()` that modifies the window or counts
  (`offers/schemas/offer.schema.ts:381-402`). Which code paths `save()` an offer
  is not yet enumerated (task 1).
- An offer whose time ended goes back on sale only through `reactivateOffer`
  (`offers/offers.service.ts:3558-3673`): one `findOneAndUpdate` guarded on the
  stored status and no reservations, setting ACTIVE, a new window, reset counts,
  `isActive: true` on publication. `update` refuses to move the window of an
  offer that is over (`assertMayMoveWindow`, `:1584-1595`). Reactivation is also
  allowed from CANCELLED and SOLD_OUT
  (`offers/utils/offer-status-machine.util.ts` rules).
- Order expiry releases stock only after `availableUntil + 30 min`, so that
  SOLD_OUT -> ACTIVE lands after the window
  (`offers/offers.service.ts:3769-3771`).
- No `offer.*` domain event exists; events are in-process EventEmitter2.
- Favourites are per offer only in both apps
  (`apps/mobile/src/features/favorites/hooks/useFavoriteToggle.ts:60-62`).
  Reverse lookup index `{ itemId: 1, isActive: 1 }` without `type`
  (`favorites/schemas/favorite.schema.ts:152`). A cancelled offer's favourites
  stay active (only account closure sets `deactivationReason`).

Notifications:

- Push sends to `deviceTokens[0]` only
  (`notifications/services/push-notification.service.ts:67`). Dead-token codes
  `registration-token-not-registered`, `invalid-registration-token`,
  `mismatched-credential` (`:312-321`) are pulled fire-and-forget (`:327-342`).
- Legacy retries: the processor re-runs a failed send up to 5 times with the
  same job id (`processors/notification.processor.ts:31-58`), but the push send
  ignores that key (`notification.service.ts:350`), so a retry after an
  unacknowledged FCM accept can duplicate.
- Before sending, only `globalPushEnabled` / `globalEmailEnabled` /
  `globalSmsEnabled` are read (`notification.service.ts:412-429`); a missing
  preference document means allowed (`:391-402`). `canSendNotification`
  (`notification-preferences.service.ts:253`) and `isInQuietHours` (`:288`) have
  no callers. Defaults: `channels.offers.push: true` (`:597`), quiet hours
  disabled in `UTC` (`:610-615`).
- The mobile favourite switch writes `channels.offers.push` and shows
  `channels.offers.push ?? false`
  (`apps/mobile/src/features/profile/screens/SettingsScreen.tsx:196-240`); no
  sender reads it. `User.preferences.notifications.push.favoriteStoreOffers`
  (default `true`, `users/schemas/user.schema.ts:655`) has no API writer:
  `UserPreferencesService` is registered (`users/user.module.ts:46, 56`) but no
  controller calls it.
- The app registers `{ deviceToken, platform }`
  (`apps/mobile/src/services/NotificationService.ts:126-150`) on AUTHENTICATED.
- `admin.user.deleted` carries `erased: boolean` and fires on closure and on
  erasure (`users/user.service.ts:1520-1535`); the notifications listener saves
  and clears the switches and empties `deviceTokens`, and the restore event
  re-enables them
  (`notifications/listeners/admin-user-events.listener.ts:28-75`).
- `OptOutManagerService` is the SMS opt-out store (used by
  `sms-notification.service.ts:81`), keyed for phone numbers: not a fit for push
  consent.
- Backend sends Android `channelId: 'food_waste_notifications'`
  (`push-notification.service.ts:218`); the app creates only `tftw_default`
  (`apps/mobile/android/app/src/main/java/com/toofreshtowaste/app/MainActivity.kt:76-89`).
- Opens are never recorded; `totalClicked` / `clickRate` are hardcoded 0
  (`notification.service.ts:610-613`); records expire after 30 days.
- Tap routing: `navigateFromNotification`
  (`apps/mobile/src/navigation/navigationRef.ts:39-159`) maps `data.trigger`.

Copy facts:

- The app prints offer prices with `toFixed(2)` and the offer's own
  `pricing.currency` (schema default `TND`, `offers/schemas/offer.schema.ts:67`)
  in every locale: OfferDetails `7.00 TND`
  (`apps/mobile/src/features/offers/screens/OfferDetailsScreen.tsx:454-459`);
  the card prints the currency before the amount
  (`design-system/components/organisms/OfferCard/OfferCard.tsx:747-753`). The
  locale `currency` key (`د.ت` in ar) is not used for offer prices.

Tooling:

- Shell: Windows PowerShell 5.1.19041. `a; b` runs `b` after `a` fails; `&&` is
  a parse error; PowerShell 7 is not installed. Git Bash `a && b` stops at the
  first failure (all checked 2026-10-29).
- Scripts exist: backend `check:all` (an `&&` chain), `test:db:local`
  (`pipefail`), `mutate:changed`, `verify:indexes:strict` (audits a live
  database); mobile `type-check`, `test`, `check:release-bundle`; web
  `type-check`, `test`, `check:design`, `check:bundle`; root `check:lockfile`.
  Rules `.claude/rules/adversarial-review.md`, `domain.md`, `testing.md` exist.

## Design

### Flow

```
A write puts an offer back on sale after it ended by stock or by time
  -> the same write stamps Offer.comeback { seq + 1, at, reason }
  -> 1-min sweep over committed stamps (no event; see Decisions, plan time)
  -> offer_comebacks episode upserted on (offerId, seq), settles
  -> waves: planner inserts planned send rows (fair order, sized to bags)
  -> each row: claim -> pre-send checks -> dispatch -> record   (state machine)
  -> next wave while the stop rules allow
```

### Units

- `offers/utils/orderable.util.ts` - `isOrderableNow(offer, now)`,
  `windowOpenAt(until, now)`, `comebackReasonOf(before, after, now)` and
  `withComebackStamp(set, reason, now)`: the only definition of "orderable",
  "window open" and "comeback" (no settings read).
- `notifications/engine/`
  - `NotificationEngine` - runs one send row through the state machine.
  - `messages/<type>.message.ts` - per type: `category` (`promotional` |
    `transactional`), `consent` key, facts loader, variants (`id`,
    `urgency: 'none' | 'stock' | 'deadline'`, required facts,
    `Record<Locale, render>`), deep link, `deliveryGuarantee` (`at-most-once`
    for `favorite_back`).
  - `NotificationPolicy` - eligibility, consent, caps, quiet hours, send key.
  - `DeliveryService` - per-device dispatch, results, token pruning.
  - `OutcomeService` - opens, purchases, opt-outs, favourite removals, stats.
  - `copy/` - the price formatter, the grapheme-safe truncation and isolates,
    the emoji map `Record<EstablishmentType, string>`, the urgency vocabularies.
- `favorites/offer-back/` - episodes, the wave planner, the sweep.
- `packages/shared` - the `favorite_back` trigger, the notification route
  registry (route name + required params) both apps test against.

### Comeback definition

**Orderable now** (`isOrderableNow`, offer-local, mirrors order creation):

1. stored `status === ACTIVE`;
2. `isActive === true` (public listings match it; an order needs the listing);
3. available bags `totalQuantity - reservedQuantity - soldQuantity > 0`;
4. `now < availableUntil` (the order's explicit time guard);
5. `availableFrom <= now + 30 days` (a `pickupDate` inside the window and within
   the DTO's 30 days exists);
6. at least one pickup slot with capacity left (`maxOrders` unset, or
   `currentOrders < maxOrders`).

These are order creation's own conditions and nothing more: the app sends
`pickupDate = max(now + 2 min, availableFrom)` and the slot separately, and the
server checks the slot only for existence and capacity, never against the clock.

The start may be in the future: order creation accepts a pickup later in the
window, so an offer that comes back with its pickup tomorrow is orderable now
and is announced as "pickup tomorrow 10:00-14:00". The establishment's status is
not offer-local; it is checked at dispatch with the other facts.

**Send cutoff** (a dispatch rule, not part of "orderable now", so the stamp
never reads settings): nothing is planned or dispatched when `availableUntil` is
less than `minMinutesBeforePickupEnds` away. The window end is the deadline the
copy states.

**Comeback**: a write after which the offer is orderable now, when immediately
before that write it was not, for one of two reasons:

- **Stock**: stored SOLD_OUT inside its window, and the write releases bags,
  raises the total, reactivates it, or a merchant puts it back on sale
  (`syncSoldOutStatus` callers, the `pre('save')` hook, `reactivateOffer`,
  `updateStatus`, `update` with a `status`).
- **Time**: stored EXPIRED, or ACTIVE / SOLD_OUT past its window, and the write
  is a reactivation (`reactivateOffer`).

The reason is decided by the state before the write alone (`comebackReasonOf`),
whichever write it is; see the plan-time Decisions.

Not a comeback in this PR: CANCELLED -> ACTIVE (undoing a cancel, or
reactivating a cancelled offer), SUSPENDED -> ACTIVE, DRAFT -> ACTIVE (a first
publication), `isActive` false -> true, establishment reactivation (open
question 1).

**A late release is not a comeback.** The order-expiry release lands after
`availableUntil + 30 min`: condition 4 fails, so `syncSoldOutStatus` still moves
SOLD_OUT -> ACTIVE (its existing behaviour, then the expiry job ends it) but no
stamp is written, so nothing can be sent.

**Stable id.** `Offer.comeback = { seq, at, reason }`. The write that makes the
comeback also does `$inc: { 'comeback.seq': 1 }` and sets `at` / `reason`, in
the same update and session (no extra round trip): `syncSoldOutStatus`'s status
update, the hook's mutation, the guarded `findOneAndUpdate` of `updateStatus`,
`update` and `reactivateOffer`. `comebackId = <offerId>:<seq>`.

**Recovery, idempotent: the stamp is the outbox.**

- An aborted transaction leaves no stamp, so only committed comebacks are ever
  read.
- The sweep (every minute, its own cron slot) finds offers with
  `comeback.at >= max(now - 24 h, flagEnabledAt)` (partial index on
  `comeback.at`) and no episode for their current `seq`, and upserts
  `offer_comebacks` on the unique `{ offerId, seq }` (`$setOnInsert`): a second
  instance or a second sweep finding the same comeback changes nothing.
- Only the latest `seq` is recovered. An older one superseded before anything
  saw it had already ended in between (a later comeback means the offer was not
  orderable again first), so no valid comeback is lost; the latest state is what
  the episode re-checks anyway.
- A new episode for an offer closes its older open episode
  (`stopReason: 'superseded'`). Per-user repeats are stopped by the send key,
  not by the episode.

### Send state machine (`notification_sends`)

```
planned --claim--> processing --checks pass--> dispatching --FCM answered--> sent
   |                   |                            |                  \--> retry_wait --due--> processing
   |                   |--quiet hours--> held --due--> processing            (all devices transient)
   |                   |--not eligible / cap / no consent / facts--> skipped
   |                   \--lease expired (crash before dispatch)--> processing (re-claimed)
   |                                                \--lease expired, no answer--> unknown
   \--holdout bucket--> holdout                          retry_wait --attempts exhausted--> failed
```

| Status        | Terminal | Holds the send key | Counted as                    |
| ------------- | -------- | ------------------ | ----------------------------- |
| `planned`     | no       | yes                | -                             |
| `processing`  | no       | yes                | -                             |
| `held`        | no       | yes                | held (count)                  |
| `dispatching` | no       | yes                | -                             |
| `retry_wait`  | no       | yes                | -                             |
| `sent`        | yes      | yes                | denominator of every rate     |
| `unknown`     | yes      | yes                | unknown (count), not in rates |
| `holdout`     | yes      | yes                | holdout group                 |
| `skipped`     | yes      | **no**             | skipped by reason, not a rate |
| `failed`      | yes      | **no**             | failed by reason, not a rate  |

- **Send key**: `favorite_back:<userId>:<offerId>:<tunisDay>`, under a partial
  unique index `{ sendKey: 1 }` with
  `partialFilterExpression: { holdsKey: true }`. Moving to `skipped` or `failed`
  sets `holdsKey: false` in the same update, so a transient condition (cap, a
  quiet-hour release that found the window closed, exhausted retries) never
  consumes the key: a later comeback or wave can tell that person. `sent`,
  `unknown` and `holdout` keep it.
- **Claims**:
  `findOneAndUpdate({ _id, status in [planned, held due, retry_wait due] or (processing and leaseUntil < now) }, { status: processing, leaseOwner, leaseUntil: now + 60 s, $inc: { attempt: 1 } })`.
  Exactly one worker wins; the others get null and move on.
- **Pre-send checks** run inside `processing`, after the claim, immediately
  before dispatch: the facts (offer, establishment, price, bags, orderable now),
  the favourite, user status and role, consent, global and category switches,
  caps, quiet hours, devices. Nothing from planning time is trusted.
- **Dispatch**: set `dispatching` with `dispatchedAt`, conditional on
  `leaseOwner` (the point of no return), then
  `PushNotificationService.dispatch`: one `send` per device not yet answered, in
  parallel, with Android `tag` and APNs `apns-collapse-id` set to the `sendId`,
  so any duplicate that did reach a device replaces the first instead of
  stacking.
- **Per device**:
  `devices: [{ tokenHash (sha256), platform, result: accepted | invalid | transient | error | ambiguous, fcmMessageId?, errorCode?, errorMessage?, attempt }]`;
  raw tokens are never stored in the row. Invalid tokens are pulled from the
  preferences; the accepted entries and the row's `sent` stay. A rejection
  without a `messaging/` code (a timeout, a socket reset after the request left)
  is `ambiguous` for that device.
- **Results**, in this order: any device accepted -> `sent` (the others are
  recorded, not retried). Else any device transient
  (`messaging/server-unavailable`, `messaging/internal-error`,
  `messaging/message-rate-exceeded`, `messaging/device-message-rate-exceeded`)
  -> `retry_wait` after 1 then 5 minutes, at most 3 attempts, each re-running
  every pre-send check and sending only to the transient devices
  (`skipTokenHashes` holds every other one, so an ambiguous device is never sent
  to twice) -> then `failed`. Else any device ambiguous -> `unknown`, never
  re-sent. Else (every device invalid or refused, or none) -> `failed`
  (`no_device` / `rejected`). `dispatch` rejecting means nothing was sent (it
  rejects only before the first send), so the row goes back to `retry_wait`.
- **Crash recovery**: crash in `processing` -> the lease expires and the sweep
  re-claims it; no push left. Crash in `dispatching` (FCM may have accepted) ->
  the sweep marks it `unknown` after the lease and never re-sends.
- **Delivery guarantee**: at most one dispatch per device per send, for
  `favorite_back`. Not exactly-once delivery: FCM acceptance is not display, a
  push FCM accepted may never show, and an `unknown` row may be a push that was
  shown. The trade: a rare lost alert over a duplicate one.
- **Waves**: an episode wave is claimed with a lease on `{ _id, wave }`. The
  planner targets `ceil(bags x peoplePerBag)` minus the rows already holding a
  key for `(episodeId, wave)`, inserts `planned` rows (E11000 on the send key =
  already planned elsewhere, skipped), then records the wave planned. A crashed
  wave is re-claimed and resumes from the rows that exist.

### Consent and preferences

Four layers, all must allow the send:

| Layer                        | Source of truth                                                                                                     | Changed by                                  | Effect on `favorite_back`                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| OS notification permission   | The phone; the app reports `osPermission: granted \| denied \| unknown` per device in `deviceState` (by token hash) | The user, in phone settings                 | `denied` devices are not sent to; `unknown` (old app, Android < 13) is |
| Global push                  | `notification_preferences.globalPushEnabled`                                                                        | Settings master switch                      | `false` -> skipped `push_disabled`                                     |
| Category                     | `notification_preferences.channels.offers.push`                                                                     | Settings favourite switch (with consent)    | `false` -> skipped `category_off`; missing key is not `false`          |
| Explicit promotional consent | `notification_preferences.consents.favoriteBack`                                                                    | First-save sheet, Settings favourite switch | must be `granted`                                                      |

- `consents.favoriteBack = { status: 'unknown' | 'granted' | 'revoked', updatedAt, source: 'first_save_sheet' | 'settings' | 'legacy_off', textVersion, snoozedUntil? }`,
  with a capped `consentHistory` (`$push` + `$slice: -20`) as evidence of each
  change and the consent text version shown.
- **Read-time mapping, one function** (`favoriteBackConsentOf(prefs)`): no
  document or no `consents` field -> `unknown`; no consent field and
  `channels.offers.push === false` (the user turned the old switch off) ->
  `revoked`, source `legacy_off`. No backfill migration.
- **The Settings switch** writes consent and `channels.offers.push` in one
  update: on -> `granted` + `true`; off -> `revoked` + `false`. It shows on only
  when consent is `granted` and the category is not `false`. It stays disabled
  while the master switch is off, as today.
- **"Not now"** sets `snoozedUntil = now + 30 days` on the server and keeps the
  status `unknown`: it holds across reinstalls and devices (not MMKV).
  `GET /notifications/consents` returns
  `{ favoriteBack: { status, promptEligible } }`, with `promptEligible` =
  `unknown` and not snoozed and not `legacy_off`. The sheet is not shown when
  that read fails: no prompt rather than a wrong one.
- **OS permission off while consent is granted**: consent stays `granted`; the
  app never changes consent from OS state. Settings shows "Notifications are off
  for this app in your phone settings" with "Open settings"
  (`Linking.openSettings()`); the sheet's "Yes" with a permanently denied
  permission records consent and shows the same notice. POST_NOTIFICATIONS is
  requested only after "Yes", never before sign-in.
- **Re-checked at dispatch**: the claim step re-reads the preference document
  (consent, switches, `deviceTokens`, `deviceState`) and the favourite; a
  consent revoked during a hold is caught at release.
- **Legacy fields**: `User.preferences.notifications.*` is neither read nor
  written (no writer exists). The legacy path keeps "missing document =
  allowed"; the engine treats a missing document as no consent.
- **Account**: closure (`erased: false`) saves and clears consent beside the
  switches and a restore puts it back; erasure (`erased: true`) deletes the
  user's `notification_sends` rows and clears consent and its history.

### Outcomes and metrics

| Event                      | Recorded when                                                                    | Counts as                        |
| -------------------------- | -------------------------------------------------------------------------------- | -------------------------------- |
| `accepted`                 | the row becomes `sent`                                                           | the rate denominator             |
| `opened`                   | first tap reported for a `sent` row by its owner                                 | open rate                        |
| `purchased_after_open`     | first order by that user on that offer within 3 h of `sentAt`, after `openedAt`  | purchase rate                    |
| `purchased_without_open`   | the same with no open                                                            | purchase rate (shown separately) |
| `opt_out: consent_revoked` | `favoriteBack` consent goes `granted -> revoked` within 24 h of `sentAt`         | opt-out rate                     |
| `opt_out: push_disabled`   | the master push switch goes off within 24 h of `sentAt`                          | opt-out rate (kind shown)        |
| `os_permission_revoked`    | a device report goes `granted -> denied` within 24 h (seen at the next app open) | its own count, not an opt-out    |
| `favorite_removed`         | the favourite is removed within 24 h of `sentAt`                                 | its own count, never an opt-out  |

- Each event is written once per row (`$exists: false` conditions), so a
  repeated tap or a replayed event does not compound.
- Rates use `sent` rows only. `held` counts once, when it ends as `sent` or
  `skipped`. `skipped`, `failed`, `unknown` and `holdout` are counts by reason,
  outside every rate.
- Attribution goes to the most recent `sent` row of that user and offer.
- Purchases come from an `order.created` event emitted after the order commits;
  a lost event costs a statistic, never money.
- `notification_stats` daily counters per
  `{ day, messageType, experimentVersion, variant, locale }`; the opt-out,
  OS-permission and favourite-removal counts are separate fields, so reports and
  A/B comparisons cannot mix them.

### A/B and holdout

- `experimentVersion` changes whenever the variant weights, `holdoutPercent` or
  the active variant set change (taken from the SystemConfig version), so a
  user's assignment is stable within a version and stats never mix versions.
- Assignment per `(userId, messageType, experimentVersion)`, SHA-256 based:
  `h1 = hash(... | 'holdout') mod 10000`, holdout when
  `h1 < holdoutPercent x 100`; otherwise `h2 = hash(... | 'variant') mod 10000`
  over the cumulative weights (sum 100). The holdout comes off the top and the
  weights split the rest: holdout 10, A 50, B 50 -> 10 % holdout, 45 % A, 45 %
  B.
- A holdout row holds the send key, so a later wave that day does not tell that
  person and the holdout stays clean. Lift = variant purchase rate minus holdout
  purchase rate (purchases within 3 h of the holdout row).
- A variant whose required fact is absent (B needs a real discount) falls back
  to A's form for that send, recorded as `variantFallback`.
- Below 100 `sent` per arm the report says "not enough data yet".

### Invariants and settings

**Immutable** (code only; a spec asserts the settings schema has no field that
reaches them, and the engine never reads one):

- explicit `granted` consent for promotional types; the global and category
  switches respected;
- facts re-read and orderable now at dispatch; price, count and window from the
  database;
- the REACT guard and the forbidden patterns;
- user `ACTIVE`, role `consumer`, not the shop's owner, no open order on the
  offer;
- one `favorite_back` per user, offer and Tunis day (the send key);
- deep links only from the shared route registry, ids validated;
- the open endpoint's ownership check; tokens never logged or stored in rows; at
  most once after dispatch;
- promotional types always have quiet hours (the window moves, it never turns
  off).

**Settings** (`SystemConfig.notificationSettings.engine`, versioned with history
and rollback; DTO bounds on write and a clamp on read, so a stored out-of-bounds
value never applies; unreadable config -> code defaults + Sentry, never "no
limit"):

| Setting                      | Default       | Bounds                                     |
| ---------------------------- | ------------- | ------------------------------------------ |
| type `enabled`               | true          | off is always allowed                      |
| quiet hours                  | 22:00 - 08:00 | start 20:00-23:59, end 06:00-10:00, >= 8 h |
| `maxPromotionalPerDay`       | 3             | 1-5                                        |
| `peoplePerBag`               | 3             | 1-10                                       |
| `waveIntervalMinutes`        | 10            | 5-60                                       |
| `maxWaves`                   | 3             | 1-5                                        |
| `settleMinutes`              | 2             | 1-15                                       |
| `minMinutesBeforePickupEnds` | 30            | 15-120                                     |
| `scarcityMaxLeft`            | 5             | 1-10                                       |
| variant weights              | A 50 / B 50   | code-defined variants only, sum 100        |
| `holdoutPercent`             | 0             | 0-50                                       |
| wording (frames, phrases)    | the code copy | `{token}` slots; the guard (see Decisions) |

Above both: `FEATURE_FAVORITE_BACK` (exact string `"true"`,
`app-config/feature-flags.ts`) is the deploy-level kill switch.

### Copy and REACT

Prices exactly as OfferDetails prints them (`toFixed(2)` + the offer's
`pricing.currency`), so the push and the screen it opens agree.

Variant A (owner's example, the control), `scarcityMaxLeft` bags or fewer:

```
en  Your saved bag is back 🥐
    Only 3 left at Le Délice: 7.00 TND instead of 12.00 TND. Pickup today until 19:00.
fr  Votre panier favori est de retour 🥐
    Plus que 3 chez Le Délice : 7.00 TND au lieu de 12.00 TND. Retrait aujourd'hui jusqu'à 19:00.
ar  عرضك المفضل رجع 🥐
    بقي 3 فقط في Le Délice: 7.00 TND بدل 12.00 TND. الاستلام اليوم حتى 19:00.
```

More bags: no "only" ("Back at Le Délice: 7.00 TND instead of 12.00 TND. 8 bags,
pickup today until 19:00."). Variant B: "Save 5.00 TND on your saved bag 🥐" /
"Le Délice has it again: 7.00 TND instead of 12.00 TND. 3 left, pickup today
until 19:00." No real discount: no "instead of", no B. The day is today /
tomorrow / a date on the Tunis calendar. A native speaker reviews the Arabic.

Never: fake countdowns or viewer counts, guilt, "last chance" unless it is the
last window, "free", CAPITALS, more than one emoji or "!", personal data.

| Rule               | Behaviour that proves it                                                                                                                                                                                         | Tests (real MongoDB unless noted)                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R** Relevance    | Recipients are exactly the users with an active `type: offer` favourite of that offer, `granted` consent, switches on, `ACTIVE` consumer, not the owner, no open order                                           | A favourite of type establishment with the same `itemId` is not selected; a favourite removed between planning and dispatch -> `skipped`; every `UserStatus` and role in one table; consent `unknown` / `revoked` / `legacy_off` / `granted`; a missing preference document   |
| **E** Eye-catching | Title <= 50 and body <= 120 graphemes (`Intl.Segmenter`); the shop name and the price inside the body's first 60 graphemes; no control characters except the isolates; nothing empty after trim                  | Worst-case fixtures: a 40-grapheme shop name cut at a grapheme boundary with "…", a name with emoji and combining marks, an Arabic shop name, 3-digit prices                                                                                                                  |
| **A** Value        | The price and old price are the re-read `pricing` values through the formatter; "instead of" and savings only when `originalPrice > discountedPrice`                                                             | The push price string equals OfferDetails' for 7, 7.5, 12.25, 0.9 (one fixture both apps test); a price changed between planning and dispatch shows the new one; no discount -> no "instead of", B falls back                                                                 |
| **C** Action       | The deep link is a registry route (`OfferDetails` + `offerId`); the app opens that offer; a malformed id goes to Home; a missing offer shows OfferDetails' not-found state; a sold-out one shows "It went fast"  | Backend and mobile both walk the shared registry (a route without a handler fails); mobile tap tests for a valid id, a malformed id, a 404, a sold-out offer, cold start                                                                                                      |
| **T** Urgency      | "Only N" only when 0 < N <= `scarcityMaxLeft` with N re-read at dispatch; "until HH:MM" is `availableUntil` in Tunis time; today / tomorrow by the Tunis day; under `minMinutesBeforePickupEnds` nothing is sent | Stock changes between planning and dispatch -> the new N; stock 0 at dispatch -> `skipped`; late expiry release -> no stamp, no send; a window starting tomorrow -> "tomorrow"; 29 vs 31 minutes before the end                                                               |
| Lexical backstop   | The runtime guard (lengths, placeholders, urgency words only in a variant whose urgency fact holds) runs on every real text; a failure -> `skipped: invalid_copy` + Sentry                                       | Broken facts (missing shop name, `NaN` price, null `availableUntil`, original below discounted) -> `skipped: invalid_facts`, never sent; a missing translation is a compile error and an unknown locale renders `en`; the catalogue spec breaks per rule when each is mutated |

The lexical checks are a backstop, not the proof: R, A, C and T are proven by
the fact-driven tests above.

Latin names and numbers inside Arabic text are wrapped in FSI U+2068 / PDI
U+2069; the device pass confirms the rendering.

### Waves

- Order: never told about any saved offer first, then the longest since their
  last such alert; ties go to the earliest saver.
- Size: `ceil(bags x peoplePerBag)` with bags re-read for each wave.
- Stops: not orderable now, the window ends within `minMinutesBeforePickupEnds`,
  offer or establishment not active, type disabled or flag off, nobody left,
  `maxWaves` reached.
- Night: a recipient in quiet hours is `held` to the window's end; the release
  re-runs every check.

### Mobile (Android)

- **Consent sheet** after the first save (the heart never waits), shown only
  when `promptEligible`: "Want a heads-up when it's back?" with the true promise
  (real price, bags left, at most a few times a day, never at night). **Yes,
  tell me** records `granted` with the text version, then asks the OS
  permission; **Not now** snoozes 30 days on the server. Three design concepts
  in one page first; the owner picks.
- **Settings**: "Saved offers back in stock", bound as in "Consent and
  preferences", with the OS-off notice.
- **Permission reporting**: the device registration sends `osPermission`, again
  on app resume when it changed.
- **Tap**: `trigger: 'favorite_back'`, `offerId`, `sendId` -> OfferDetails
  through the registry; cold start, background and the foreground toast share
  the route; the open is reported fire-and-forget (no AbortController).
- **"It went fast"** on OfferDetails reached from this push on a sold-out offer.
- **Android channel** "Offers" beside `tftw_default`, created at start;
  `favorite_back` uses it.

### Release scope

**Android only.** iOS is not built or released here (no macOS runner, iOS fonts
unregistered). The backend sets the APNs fields and the JS is shared, but iOS
consent, permission and delivery are not accepted by this PR; an iOS release
needs its own device gate (open question 4).

### Rollout and retention

1. Backend deploy with `FEATURE_FAVORITE_BACK` off: comeback stamps are written
   and the consent API is live; no episode or send is created.
2. Android release with the sheet, the switch, permission reporting, tap routing
   and the Offers channel.
3. The flag on (`flagEnabledAt` recorded). Comebacks before it are never
   announced. Until a user answers the sheet in the new app their consent is
   `unknown`, so users of older app versions receive nothing.

- Existing users: no backfill sends; `unknown` -> the sheet on their next save;
  `legacy_off` -> no sheet, the switch shows off.
- `notification_sends`: TTL 90 days on `createdAt`; token hashes only; deleted
  on erasure.
- `notification_stats`: aggregates without user ids, TTL 24 months.
- `offer_comebacks`: TTL 30 days after `done`.
- Consent and its history: on the preference document for the account's life;
  saved and cleared on closure, restored with the account, cleared on erasure.
- Legacy `notifications` records: unchanged (30-day TTL).

### Edge cases

| Case                                                                       | Handling                                                   |
| -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Bag released after the window closed (order expiry)                        | no stamp, nothing sent                                     |
| Back, then sold out again before dispatch                                  | re-read finds 0, row `skipped`, key released               |
| Back twice the same Tunis day                                              | new `seq`, new episode; the send key blocks a repeat       |
| Reactivated with a window starting tomorrow                                | orderable now; copy says tomorrow; cutoff = the window end |
| Price changed between planning and dispatch                                | copy uses the re-read price                                |
| Offer cancelled / suspended / hidden, shop suspended mid-episode           | dispatch check stops it; episode stops at the next wave    |
| User PENDING / SUSPENDED / BLOCKED / DELETED / ANONYMIZED, or not consumer | `skipped` with the reason                                  |
| Unsaved between waves, already ordered, owns the shop                      | `skipped` with the reason                                  |
| Consent revoked while held                                                 | caught at release, `skipped`                               |
| No device / every token dead / every device OS-denied                      | `failed: no_device` / tokens pruned / `skipped: os_denied` |
| Two instances, a crash, a lost job                                         | leases, unique keys, the sweeps (state machine)            |
| A merchant toggles a sold-out offer on and off                             | a new `seq` each time; the send key allows one a day       |
| FCM times out after the request left                                       | `unknown`, never re-sent                                   |
| Admin disables the type or the flag goes off mid-episode                   | stops at the next claim                                    |
| Unknown user language                                                      | `en` (`noticeLocale`)                                      |

## Gate

Run in **Git Bash**, never as a PowerShell `;` list (PowerShell 5.1 runs the
next command after a failure):

```bash
bash -c 'set -euo pipefail
pnpm check:lockfile
pnpm --filter @foodwaste/backend check:all
pnpm --filter @foodwaste/backend test:db:local
pnpm --filter @foodwaste/mobile type-check
pnpm --filter @foodwaste/mobile test
pnpm --filter @foodwaste/mobile check:release-bundle
pnpm --filter @foodwaste/web type-check
pnpm --filter @foodwaste/web test
pnpm --filter @foodwaste/web check:design
pnpm --filter @foodwaste/web check:bundle'
```

`set -e` stops at the first non-zero exit and `pipefail` keeps a piped failure
(as in `test:db:local`) from being hidden. Proving the runner: the same chain
with a step replaced by `false` must exit 1 without running the next step.

Then, in order:

1. `db:migrate` on the local replica set, then
   `pnpm --filter @foodwaste/backend verify:indexes:strict` (new indexes on
   `offers`, `notification_sends`, `offer_comebacks`, `notification_stats`).
2. `pnpm --filter @foodwaste/backend mutate:changed` on the engine, the policy,
   `orderable.util.ts` and the planner; every survivor answered.
3. The four lenses of `.claude/rules/adversarial-review.md`, one agent each.
4. Owner device pass, **Android only**, production AAB, en / fr / ar: the sheet
   (yes / not now / permission denied), a real comeback push, Arabic layout with
   a Latin shop name, tap to the offer and to a sold-out offer, quiet hours,
   `check:fresh-install` before it.

## Tasks & Acceptance

In build order; each lists what it depends on.

- [x] **1. Comeback detection** (offers; none). `isOrderableNow`,
      `comebackReasonOf`, `withComebackStamp`; the stamp in the five writes that
      put an offer back on sale (`syncSoldOutStatus`, the `pre('save')` hook,
      `updateStatus`, `update` with a status, `reactivateOffer`); partial index.
      Plan:
      `docs/superpowers/plans/2026-10-29-notification-engine-1a-foundations.md`
      tasks 1-4. Acceptance: a `describe.each` table drives order creation and
      `isOrderableNow` from the same rows and they agree; each comeback path
      stamps `seq + 1` once; the late expiry release, a CANCELLED reactivation,
      an administrator lifting a suspension, a first publication and an un-hide
      stamp nothing; an aborted transaction stamps nothing.
- [ ] **2. Shared contracts** (packages/shared; none). `favorite_back`, the
      notification route registry (plan 1A task 5), the consent and open DTOs
      through the generated types (with their endpoints: consent in plan 1B,
      open in 1C, since `pnpm generate` reads the running API). Acceptance: the
      backend spec and the mobile test both fail on a route without a handler.
- [x] **3. Delivery** (none). Every device (max 10), per-device results, token
      hashes, `tag` / `apns-collapse-id`, legacy success = one accepted.
      Acceptance: 3 tokens -> 3 sends; an invalid one pruned while the accepted
      results stay; an 11th registration evicts the oldest; a legacy push with
      one dead and one live token succeeds without a Bull retry; all dead -> the
      legacy retry still runs.
- [ ] **4. Consent and preferences** (2). `consents.favoriteBack`, the read-time
      mapping, snooze, `deviceState`, `GET` / `PUT` consents, the switch's
      combined write, closure / restore / erasure. Acceptance: tables over no
      document, no `consents`, `channels.offers.push` false / true / missing
      key, `globalPushEnabled` false, each consent status; snooze at 29 / 31
      days; closure then restore keeps `granted`; erasure deletes rows.
- [ ] **5. Engine core and copy** (2). Message definition, catalogue (exactly
      `['favorite_back']`), composer, formatter, truncation, isolates, emoji
      map, runtime guard. Acceptance: the REACT table's E / A / lexical rows;
      the formatter fixture shared with mobile; each guard rule mutated breaks a
      test.
- [ ] **6. Send ledger and state machine** (3, 4, 5). `notification_sends`, the
      partial unique key, claims and leases, `dispatching` / `unknown`,
      `retry_wait`, `held`, caps, quiet hours, its sweep and cron slot.
      Acceptance: two workers claiming one row -> one dispatch; a crash in
      `processing` re-claimed and sent once; a crash in `dispatching` ->
      `unknown`, no re-send; all-transient -> retries at 1 and 5 min then
      `failed` with the key released; a cap skip releases the key and a later
      comeback reaches the user; 21:59 / 22:00 / 07:59 / 08:00 Tunis; held and
      released into a closed window -> `skipped`.
- [ ] **7. Settings and experiments** (6). Engine settings with bounds and read
      clamps, the invariants spec, `experimentVersion`, assignment, holdout.
      Acceptance: an out-of-bounds stored value is clamped; no setting reaches
      an invariant; holdout 10 / A 50 / B 50 over 10,000 ids lands within 1
      point of 10 / 45 / 45; a weights change starts a new version and
      assignment is stable inside one.
- [ ] **8. Episodes and waves** (1, 6, 7). `offer_comebacks`, the event handler,
      the sweep and cron slot, settle, planner, order, size, stops, wave lease.
      Acceptance: the event twice, plus the sweep -> one episode; a lost event
      -> the sweep creates it; a superseded `seq` closes; `ceil(bags x 3)` rows
      in wave 1 in fairness order; a crashed wave resumes without a second row
      per user; every stop rule.
- [ ] **9. `favorite_back` message** (1, 5). Facts loader, variants A and B in
      en / fr / ar. Acceptance: the REACT table's R and T rows end to end.
- [ ] **10. Outcomes** (6). Open endpoint, `order.created` after commit,
      attribution, opt-out kinds, favourite removal, stats. Acceptance: another
      user's open refused; a second tap not counted; purchase at 2 h 59 counted,
      3 h 01 not; a favourite removal never counted as an opt-out; a consent
      revoke at 23 h counted, at 25 h not; held / skipped / failed / unknown /
      holdout outside every rate.
- [ ] **11. Mobile, Android** (2, 4, 10; the sheet's build waits for the owner's
      concept pick). Consent client, sheet, permission flow, `osPermission`
      reporting, Settings switch and OS-off notice, registry tap routing, open
      report, "It went fast", the Offers channel, en / fr / ar keys. Acceptance:
      sheet shown / not shown per `promptEligible`; offline read -> no sheet;
      "Yes" with permission denied keeps `granted` and shows the notice; tap
      tests from the REACT table's C row; locale parity.
- [ ] **12. Web admin** (7, 10). Rules and Performance tabs, empty / loading /
      error states, bound validation, en / fr / ar keys. Acceptance: an
      out-of-bounds value refused with a translated message; "not enough data
      yet" below 100; `check:design`, `check:bundle`.
- [ ] **13. Verification** (all). Everything in "## Gate", in order.

## Decisions

- 2026-10-29, owner: one central engine; "your favourite is back" is the
  trigger, not the copy (clarified twice by the owner).
- 2026-10-29, owner: this PR builds the engine, fixes the basics (all devices,
  the switch, quiet hours) and ships `favorite_back`; the ~25 existing types
  move over in later PRs, one group at a time. Rejected: everything in one PR
  (too large to review and test in three locales); engine first, message later
  (slower to users).
- 2026-10-29, owner: fair waves of about 3 people per bag, those not told last
  time first, re-checked each wave. Rejected: everyone at once (199 of 200
  disappointed for one bag, teaching users to ignore alerts); best customers
  first (new users never get a chance).
- 2026-10-29, owner: explicit consent asked at the first save; the Settings
  switch changes it. Rejected: on by default (no explicit opt-in, Apple 4.5.4
  risk); off until turned on (almost nobody finds it).
- 2026-10-29, owner: approach A - messages defined in code, REACT enforced by
  tests and a runtime guard, the admin controls switches, numbers and the A/B
  split. Rejected: B, copy edited in the database (rules only checked on save,
  facts and translations drift); C, a third-party platform (cost, user data
  leaves our servers, a second consent store, the facts check still ours).
- 2026-10-29, owner (sections 1-5 approved): the defaults above (quiet hours,
  caps, wave numbers, 3 h purchase window, 24 h opt-out window, 90-day
  retention); currency as the app writes it (`TND` en / fr, `د.ت` ar);
  `channels.offers.push` not reused as consent because it never meant consent.
- 2026-10-29, owner review of the spec, corrections:
  - **Currency** (corrects the line above): the app prints offer prices as
    `toFixed(2)` + the offer's `pricing.currency` in every locale
    (`OfferDetailsScreen.tsx:454-459`); the locale `د.ت` key is not used for
    prices. The push matches OfferDetails: `7.00 TND`, so the push and the
    screen it opens agree.
  - **"Window open" replaced by "orderable now"**: order creation accepts a
    pickup later in the window, so an offer whose pickup starts tomorrow is
    announced; the cutoff is the last bookable slot's end. Rejected: requiring
    the window to have started (it would hide orderable offers and contradict
    the "tomorrow" copy).
  - **Comebacks** are the two endings the owner named, stock and time;
    CANCELLED, SUSPENDED, DRAFT, un-hide and establishment reactivation are not
    comebacks in this PR (open question 1).
  - **Stable comeback id** `Offer.comeback.seq`, stamped in the write that makes
    the comeback, with an idempotent upsert from the event and the sweep.
    Rejected: an episode keyed by time (two writes in one millisecond, clock
    skew between instances); deriving comebacks only from the sweep (up to 5
    minutes late).
  - **Delivery guarantee** at most once per device after dispatch; ambiguous ->
    `unknown`, never re-sent; `tag` / `apns-collapse-id` = `sendId`. Rejected:
    at-least-once with retries after an ambiguous dispatch (a duplicate
    promotional push costs more trust than a lost one).
  - **Send key** held only while a send is live or done (`holdsKey` partial
    unique index); skipped and failed release it. Rejected: a plain unique key
    (a cap or transient failure would block the user for the day).
  - **Consent layers** (OS, global, category, explicit consent) all required;
    the old switch value `false` reads as `revoked` (`legacy_off`); snooze on
    the server. Rejected: a backfill migration (writes every document for a
    value a read-time function gives); snooze in MMKV (lost on reinstall, per
    device).
  - **Opt-out** = consent revoked or master push off; a favourite removal and an
    OS permission change are separate counts.
  - **Holdout** taken off the top, weights split the rest; any change starts a
    new `experimentVersion`.
  - **Invariants** fixed in code; settings bounded, clamped on read;
    `FEATURE_FAVORITE_BACK` as the deploy kill switch. `peoplePerBag` upper
    bound lowered from 20 to 10.
  - **Release scope** Android only; the device gate is Android only.
  - **Gate** runs in Git Bash under `set -euo pipefail` (PowerShell 5.1 `;`
    continues after a failure, checked).
  - **Legacy boundary**: only the shared sender, registration, the consent write
    of the existing switch and the account listener change for legacy types; the
    legacy channel id, copy and retries are unchanged.
- 2026-10-29, found while writing the implementation plan (corrects "the cutoff
  is the last bookable slot's end" above): order creation never checks a slot
  against the clock, only its existence and capacity, and the app sends
  `pickupDate = max(now + 2 min, availableFrom)`. "Orderable now" is therefore
  exactly order creation's conditions (ACTIVE, visible, bags, before
  `availableUntil`, start within 30 days, a slot with capacity), and the send
  cutoff is `availableUntil - minMinutesBeforePickupEnds`, applied at planning
  and dispatch only, so the stamp inside the order transaction reads no
  settings. Rejected: slot end times as the cutoff (a rule order creation does
  not have, so the push could refuse an offer the app can still sell, or the
  reverse).
- 2026-10-29, plan 1A, found while checking every write against the code:
  - **Sweep only, no `offer.came-back` event** (reverses "Rejected: deriving
    comebacks only from the sweep (up to 5 minutes late)" above). The stamp is
    committed with the write, so a sweep reading `comeback.at` every minute is a
    polling outbox: nothing is lost, an aborted write is never seen, and the lag
    (at most a minute) sits inside `settleMinutes` (at least 1) anyway.
    Rejected: the event plus a recovery sweep (an `EventBusService` dependency
    and an after-commit emit at every call site, including the order paths, for
    a minute nobody would notice; the sweep is needed anyway).
  - **The reason comes from the state before the write alone**
    (`comebackReasonOf(before, after, now)`): EXPIRED, or ACTIVE / SOLD_OUT past
    its window -> time; SOLD_OUT inside it -> stock; anything else -> none; and
    the offer must be orderable now after it. On every write the spec named it
    gives the spec's answer. Rejected: a per-write `via` argument (two names for
    one rule; it decided nothing the before-state did not).
  - **A merchant putting a sold-out offer back on sale is a stock comeback**
    (`PATCH /offers/:id/status`, and `PATCH /offers/:id` carrying `status`, both
    of which the comeback list above left out). `bagsGuard` only allows it with
    a bag left, so it is "sold out, then available again", the owner's trigger.
    Toggling cannot spam: the send key allows one `favorite_back` per person,
    offer and Tunis day, under `maxPromotionalPerDay`. Open question 9 asks the
    owner to confirm; a veto is one argument (`null`) at those two writes.
  - **"ACTIVE with no bag left" dropped from the stock before-states**: every
    stock write runs the stock sync, which moves it to SOLD_OUT, and `bagsGuard`
    refuses ACTIVE without a bag, so the state does not last past a write; a
    missed stamp there would cost one promotional push, not a wrong one.
  - **One list of the fields "orderable" reads** (`ORDERABLE_FIELDS`):
    `writeOfferUpdate`'s four-field projection would have hidden every
    quantity-raise comeback; `STATUS_REF_FIELDS` is now derived from it. **One
    "window open" rule**: `windowStillOpen` calls `windowOpenAt`.
  - **The save hook stamps too**, though only `create()` saves an offer today (a
    new document, never a comeback): a later `save()` path must not reopen an
    offer silently.
  - **Delivery**: one `getMessaging().send` per device under
    `Promise.allSettled`, not `sendEachForMulticast` (also one request per
    token; separate sends keep every spec's FCM stub valid). A device answer
    without a `messaging/` code is `ambiguous`. The stale-token list exists once
    (`classifyFcmError`). `dispatch` rejects only before anything is sent. A
    row's result follows from its devices in a fixed order (accepted -> `sent`;
    else transient -> `retry_wait` to those devices only; else ambiguous ->
    `unknown`; else `failed`), so at most once holds per device, not per row.
    Rejected: one ambiguous device making the whole row `unknown` (it would drop
    a retry to a phone that was never reached). The earlier
    "`messaging/unavailable`" was not a real code; it is
    `messaging/server-unavailable`.
  - **`favorite_back` maps to `NotificationChannel.OFFERS`** in
    `getChannelFromTrigger`, whose fallback is ADMIN; a spec asserts it.
- 2026-10-29, owner: **yes to open question 9**. A merchant putting a sold-out
  offer back on sale (`PATCH /offers/:id/status`, or `PATCH /offers/:id` with a
  `status`) is a stock comeback; both writes stamp.
- 2026-10-29, correction found in plan 1A Task 5: `getChannelFromTrigger` only
  files the stored notification record's `channel` (`createNotificationRecord`);
  `checkUserPreferences` reads the global push / email / sms switches, not the
  channel. So `favorite_back -> OFFERS` labels the record and switches nothing.
  The `favorite_back` consent stays the engine's own check (plan 1B), never the
  channel. `sendTriggeredNotification` returns `[]` for `favorite_back` (no
  template is seeded), so the engine sends through its own copy and
  `PushNotificationService.dispatch`, never that method. `openapi.json` /
  `api.generated.ts` list the trigger enum and lack `favorite_back` until
  `pnpm generate` runs against a local backend (moved to plan 1B, which adds the
  consent endpoints and must regenerate anyway; the backend boots with
  DATABASE_URL and Redis on docker).
- 2026-10-29, plan 1A Task 6 review: **a device token belongs to one account.**
  Sending to every device widened an old gap (the app's unregister is
  best-effort, so a phone that changes account could stay in the previous
  account's list and show its pushes). Registration now releases the token from
  every other account in the same call. The cap is
  `NOTIFICATION_DEVICE_TOKENS_MAX` in
  `common/constants/document-limits.constant.ts` (the embedded-array rule), not
  a push util constant.
- 2026-10-29, plan 1A Task 6 review: **"at most one dispatch" is per send call,
  not per delivery.** firebase-admin 13.10.0 retries a request itself on
  ECONNRESET / ETIMEDOUT / 503 (`defaultRetryConfig`, up to 4), so an ambiguous
  network failure can still deliver twice. The engine's messages carry `tag`
  (android.notification.tag + apns-collapse-id), so a duplicate replaces the
  first on the phone instead of stacking. Legacy pushes carry no tag and keep
  today's behaviour.
- 2026-10-29, plan 1A final review: registration releases a token from other
  accounts **without proof of possession**: whoever holds a phone's FCM token
  can detach it from its account. Accepted: that holder could already attach the
  token to their own account before this change, and the token is not a secret
  the server can verify. The DTO now bounds it (`@IsNotEmpty`,
  `@MaxLength(4096)`). Stored duplicates (possible under the old read-check-push
  registration) are de-duplicated at send, and logout pulls every copy.
- 2026-10-29, owner: **the admin can edit the wording** (partly reverses
  "approach A - messages defined in code" and its rejection of B, copy edited in
  the database). The code copy stays the shared default; the admin overrides any
  frame (variants A / B, title and body) or fact phrase (price with or without a
  discount, stock scarce or plenty, pickup today / tomorrow / date) per locale,
  in `SystemConfig.notificationSettings.engine.copy` (versioned, rollback,
  "reset to default" deletes the override). The two risks that made B a rejected
  option are closed in code:
  - **Facts drifting:** the admin types `{token}` slots only. The code picks
    which phrase is true from the facts re-read at dispatch, and fills every
    number, name and time.
  - **Rules checked only on save:** one guard module runs at save time (every
    locale complete, allowed and required tokens, lengths on worst-case facts,
    forbidden patterns) and again on every real send. A failing admin text falls
    back to the code default for that send, with a Sentry report. A copy change
    starts a new `experimentVersion`. The guard and the forbidden patterns stay
    invariants no setting reaches. Backend in plan 1B, the editor in plan 3.
    Rejected: free text with no slots (a typed "only 2 left" can be false);
    code-only copy (the owner wants the admin to control the wording).
- 2026-10-29, plan 1B scope: spec task 9 (the `favorite_back` message) moves
  from plan 1C into 1B. Task 5's catalogue assertion and task 6's engine are
  tested against the real message, not a fake that 1C would replace. Recipient
  selection stays with 1C's planner.
- 2026-10-29, plan 1B, found while checking `SystemConfig` (corrects
  "`SystemConfig.notificationSettings.engine`, versioned" above, and the
  admin-wording entry's storage): `system_configs` holds one document per unique
  `configKey` with a strict `notificationSettings` subdocument that strips
  unknown keys, so it cannot keep versions. The engine settings and the admin
  wording live in their own append-only collection, one document per version.
  History and rollback come free: a rollback writes a new version copied from an
  old one. Rejected: widening `SystemConfig` (a history array inside one
  document, and a hardcoded mapper to change).
- 2026-10-29, plan 1B: the erasure flag on `AdminUserDeletedEvent` is
  `hardDelete` (the emitter's argument is named `erased`); the listener reads
  `hardDelete`.
- 2026-10-29, plan 1B, design choices (chosen; rejected):
  - **Holdout after the checks, not at planning**, so the holdout group holds
    eligible people only. Rejected: assigning at planning, which would count
    people who would have been skipped.
  - **Running a send row:** a Bull `engine-send` job at concurrency 1 runs it,
    and a 5-minute sweep with its own cron slot and lock catches anything lost.
    Rejected: the cron alone (up to 5 minutes late for every send). 1C sizes the
    concurrency.
  - **The lease lives in `nextAttemptAt`.** Rejected: a separate `leaseUntil` (a
    second index for the same "when may this row run" fact).
  - **`retryTokenHashes` stored explicitly.** Rejected: deriving them from the
    device results, because a rejected dispatch leaves none.
  - **The engine reads the devices itself** to tell `no_device` from
    `os_denied`. Rejected: trusting `dispatch`'s empty result, which means both.
  - **Settings write:** a whole-object PUT with `baseVersion`, returning 409 on
    a stale base. A reset is an override without that slot. Rejected: a merge
    PATCH (two admins would silently mix edits).
  - **Wording save errors** are `VALIDATION_FAILED` with `errors[]` (slot,
    locale, rule). Rejected: a new error envelope.
  - **`experimentVersion` never goes back**, even on a rollback, so stats from
    two periods never share a version.
  - **The per-person `quietHours` field is not read.** The engine uses the
    global window (22:00 - 08:00 by default, admin-set).
  - **OpenAPI types:** generated from a scratch boot (empty working directory,
    an environment built from nothing, a scratch database on the local replica
    set, a throwaway Redis). Rejected: `backend dev`, which reads `.env` and may
    reach production; hand-editing `openapi.json`.
- 2026-10-29, plan 1A gate passed (working tree, not yet committed).
  - Types, lint, format, backend unit tests, docs, mobile type-check, web
    type-check, mobile navigation, release bundle, `verify:indexes:strict` on a
    scratch database, and knip all exit 0.
  - `test:db:local`: 123 of 123 suites.
  - The three Redis suites failed first with ERR AUTH: `foodwaste-redis` was
    stopped and another project's server held 6379. They passed 50/50 on a
    throwaway Redis at 6380.
  - Stryker unit run on `orderable.util.ts` (81 killed, 1 survived) and
    `push-device-result.util.ts` (30 killed, 2 survived). The 3 survivors are
    now killed by new rows (an unset slot limit; an accepted device with no
    message id; the first device with an error message), each re-proven by hand.
  - `offer-stock-status.util.ts` is covered by plan 1A Task 3's manual
    mutations, because its real-MongoDB Stryker run does not finish within a
    timebox.
  - Spec tasks 1 and 3 are done. Task 2's consent and open DTOs come with their
    endpoints in 1B and 1C.

## Open questions

1. Non-blocking: should a merchant undoing a cancel, reactivating a cancelled
   offer, or un-hiding an offer count as a comeback? Today: no.
2. Non-blocking: a "new offer from a shop you saved" message needs shop
   favourites, which neither app writes today.
3. Blocking for release, not for development: a native speaker reviews the
   Arabic copy.
4. Blocking for an iOS release only: iOS needs its own device gate (APNs,
   permission prompt, the sheet); the AASA Team ID is still a placeholder.
5. Non-blocking: the legacy `channelId: 'food_waste_notifications'` (falls back
   to the default channel) is left for the first legacy migration.
6. Non-blocking: FCM delivery receipts (BigQuery export) are not used, so
   "accepted" is the strongest delivery fact.
7. Non-blocking: which legacy message group moves onto the engine first.
8. Non-blocking: `User.preferences.notifications.*` has no writer and no reader;
   remove it in a later cleanup.
9. Answered 2026-10-29 (owner: yes): a merchant putting a sold-out offer (with
   bags left) back on sale counts as a stock comeback. See Decisions.
10. Non-blocking, separate mechanical PR: one shared day-in-ms constant (three
    private `DAY_MS` copies and ~38 files with day literals).
11. Non-blocking, owned by whoever adds the first `save()` of a stored offer:
    the save hook judges `before` from post-modification values. That path must
    capture the prior status, availableUntil and comeback in `post('init')`
    `$locals`, and never `set('comeback', { seq: 1 })` on a document loaded with
    a projection (it would reset seq and collide with an old `<offerId>:1`).
12. Plan 1B: one `ensurePreferences` (upsert with `$setOnInsert`) for every
    first-time reader (other `createDefaultPreferences` callers race on E11000),
    folding `addDeviceToken`'s local catch into it; the settings clamp asserts
    `minMinutesBeforePickupEnds` floor > 2 min (the app's pickupDate lead);
    assert `deepLink(...).params` keys equal `NOTIFICATION_ROUTES[type].params`
    and drop the registry-literal test; the engine tells "no device" from "every
    device skipped" (`dispatch` returns `[]` for both).
13. Plan 1C: the sweep is a lookback window de-duplicated on `{offerId, seq}`,
    never a "since last run" cursor (`comeback.at` is taken before the
    transaction commits); assert its winningPlan uses `offers_comeback_at`; a
    stamp means "a write judged this a comeback", so planning and dispatch
    re-check `isOrderableNow`, `isDeleted` and the establishment.
14. First legacy migration: `PushNotificationService.sendBulk` (no caller) puts
    the raw token in result metadata; delete it or hash the token.
15. Non-blocking follow-up: "bags left" is computed in five places
    (`availableBags`, the stock sync, `committedBags`, the schema virtual, the
    save hook); the stock sync could call `availableBags` (a document missing a
    count gives NaN today, 0 with `availableBags`).
16. Owner, before the first deploy of this branch (read-only): run
    `db:migrate:status` against production (the release step fails the deploy
    when `offers` exceeds MIGRATE_AUTO_INDEX_MAX_DOCS, though this partial index
    starts empty); size rows with duplicate tokens, rows with more than 10
    tokens, and tokens present in more than one account.
17. Non-blocking, noticed in plan 1B:
    `admin/services/order-management.service.ts:414` hand-lists the terminal
    order statuses; it could derive them from the one list plan 1B adds
    (`OPEN_ORDER_STATUSES` and its complement).
