---
status: done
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
  `unknown` and not snoozed and not `legacy_off` and the master push switch not
  off (no document, or `globalPushEnabled === true`). The sheet is not shown
  when that read fails: no prompt rather than a wrong one.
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
- [x] **2. Shared contracts** (packages/shared; none). Done: route registry in
      plan 1A, consent types `b9ba566c`, open and stats types `8920d207`.
      `favorite_back`, the notification route registry (plan 1A task 5), the
      consent and open DTOs through the generated types (with their endpoints:
      consent in plan 1B, open in 1C, since `pnpm generate` reads the running
      API). Acceptance: the backend spec and the mobile test both fail on a
      route without a handler.
- [x] **3. Delivery** (none). Every device (max 10), per-device results, token
      hashes, `tag` / `apns-collapse-id`, legacy success = one accepted.
      Acceptance: 3 tokens -> 3 sends; an invalid one pruned while the accepted
      results stay; an 11th registration evicts the oldest; a legacy push with
      one dead and one live token succeeds without a Bull retry; all dead -> the
      legacy retry still runs.
- [x] **4. Consent and preferences** (2). Done in plan 1B: `ff3b86f7`,
      `c98daa33`, fixes `39166aea`. `consents.favoriteBack`, the read-time
      mapping, snooze, `deviceState`, `GET` / `PUT` consents, the switch's
      combined write, closure / restore / erasure. Acceptance: tables over no
      document, no `consents`, `channels.offers.push` false / true / missing
      key, `globalPushEnabled` false, each consent status; snooze at 29 / 31
      days; closure then restore keeps `granted`; erasure deletes rows.
- [x] **5. Engine core and copy** (2). Done in plan 1B: `a2d0e7d6`, `106a67bd`,
      `eab8fd4a`, fixes `39166aea`; the mobile side of the shared formatter is
      plan 2 (open question 19). Message definition, catalogue (exactly
      `['favorite_back']`), composer, formatter, truncation, isolates, emoji
      map, runtime guard. Acceptance: the REACT table's E / A / lexical rows;
      the formatter fixture shared with mobile; each guard rule mutated breaks a
      test.
- [x] **6. Send ledger and state machine** (3, 4, 5). Done in plan 1B:
      `d370b7ff`, `7e2d753b`, fixes `39166aea`. `notification_sends`, the
      partial unique key, claims and leases, `dispatching` / `unknown`,
      `retry_wait`, `held`, caps, quiet hours, its sweep and cron slot.
      Acceptance: two workers claiming one row -> one dispatch; a crash in
      `processing` re-claimed and sent once; a crash in `dispatching` ->
      `unknown`, no re-send; all-transient -> retries at 1 and 5 min then
      `failed` with the key released; a cap skip releases the key and a later
      comeback reaches the user; 21:59 / 22:00 / 07:59 / 08:00 Tunis; held and
      released into a closed window -> `skipped`.
- [x] **7. Settings and experiments** (6). Settings done in plan 1B: `ae45e214`,
      fixes `39166aea`; experiments and holdout moved to a later PR (owner,
      2026-10-29). Engine settings with bounds and read clamps, the invariants
      spec, `experimentVersion`, assignment, holdout. Acceptance: an
      out-of-bounds stored value is clamped; no setting reaches an invariant;
      holdout 10 / A 50 / B 50 over 10,000 ids lands within 1 point of 10 / 45 /
      45; a weights change starts a new version and assignment is stable inside
      one.
- [x] **8. Episodes and waves** (1, 6, 7). Done in plan 1C: `27d8fc2b`,
      `c8200d68`, `8920d207`, fixes `03150c4a`. `offer_comebacks`, the event
      handler, the sweep and cron slot, settle, planner, order, size, stops,
      wave lease. Acceptance: the event twice, plus the sweep -> one episode; a
      lost event -> the sweep creates it; a superseded `seq` closes;
      `ceil(bags x 3)` rows in wave 1 in fairness order; a crashed wave resumes
      without a second row per user; every stop rule.
- [x] **9. `favorite_back` message** (1, 5). Done in plan 1B (one wording,
      variant B with the A/B PR): `106a67bd`, `eab8fd4a`, types `b9ba566c`,
      fixes `39166aea`. Facts loader, variants A and B in en / fr / ar.
      Acceptance: the REACT table's R and T rows end to end.
- [x] **10. Outcomes** (6). Done in plan 1C: `8920d207`, fixes `03150c4a`; the
      purchase is two metrics, attributed and successful (owner 2026-10-31, see
      Decisions). Open endpoint, `order.created` after commit, attribution,
      opt-out kinds, favourite removal, stats. Acceptance: another user's open
      refused; a second tap not counted; purchase at 2 h 59 counted, 3 h 01 not;
      a favourite removal never counted as an opt-out; a consent revoke at 23 h
      counted, at 25 h not; held / skipped / failed / unknown / holdout outside
      every rate.
- [x] **11. Mobile, Android** (2, 4, 10; the sheet's build waits for the owner's
      concept pick). Consent client, sheet, permission flow, `osPermission`
      reporting, Settings switch and OS-off notice, registry tap routing, open
      report, "It went fast", the Offers channel, en / fr / ar keys. Acceptance:
      sheet shown / not shown per `promptEligible`; offline read -> no sheet;
      "Yes" with permission denied keeps `granted` and shows the notice; tap
      tests from the REACT table's C row; locale parity. Code done 2026-10-31
      (plan 2): `6d4e4fa3`, review fixes `dee83fb8`, contextual permission ask +
      sign-out unlink `d574d659`, sign-out fix `f52fde8d`; backend check
      `c5e61bab`. Gate: mobile 335 suites / 6534 tests / 454 snapshots, lint,
      release bundle, knip, backend favourites + notifications unit and
      real-MongoDB specs, shared tests. Left: the owner's Android device pass
      (en / fr / ar, largest text) and `check:fresh-install`; the box stays open
      until then. Owner 2026-11-06: the latest version is uploaded to the Play
      Store and works correctly; the box is closed on that report (which items
      of the pass it covered was not itemised).
- [x] **12. Web admin** (7, 10). Rules and Performance tabs, empty / loading /
      error states, bound validation, en / fr / ar keys. Acceptance: an
      out-of-bounds value refused with a translated message; "not enough data
      yet" below 100; `check:design`, `check:bundle`. Done 2026-11-02 (concept
      A, B's phone preview in the wording dialog, P1 Performance): web 4,209
      tests, type-check, lint 0 errors, knip, `check:design`, `check:bundle`
      (both tabs are lazy chunks, 88 routes within 20 KB). Four lenses run once,
      one fix wave (lens files in `.superpowers/sdd/2026-11-02-...-web-admin/`).
      Not done: a browser pass in fr / ar against the live API (open questions
      42-44 hold what the wave left).
- [x] **13. Verification** (all). Everything in "## Gate", in order. 2026-11-06,
      in worktree `C:\WFA-verify` on master `e21c83da`: the chain green (backend
      `check:all`, `test:db:local` 155/155 suites; mobile types, lint,
      `check:deps`, 361 suites, release bundle; web types, 192 suites,
      `check:design`, `check:bundle`); the chain stopped at the first red step
      when mobile tests failed mid-wave, so the runner proof holds. Step 1:
      `db:migrate` created all 13 engine indexes; `verify:indexes:strict`
      reports 0 missing and fails on 3 non-engine mismatches (open question 47).
      Step 3: four lenses, one fix wave (Decisions, 2026-11-06). Step 4: closed
      on the owner's report (task 11). **Open: step 2**, the mutation run was
      stopped by the machine running low on memory (six Stryker workers at ~2.7
      GB each) before it reported; rerun with fewer workers. 2026-11-07: strict
      reports 0 mismatched after migration `20261106-01` (open question 47). The
      mutation rerun was stopped on the owner's word at about 20 minutes, to run
      another day: `--concurrency 2` is one runner and one checker, over 1,037
      mutants. 2026-11-07: step 2 waived by the owner for this PR (Decisions).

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
  - Committed as `e576242a` on the owner's go-ahead.
- 2026-10-29, owner: **A/B testing and the holdout move to a later PR.** This PR
  ships one wording, which the admin can edit. Gone from this PR: variant B, the
  variant weights, `holdoutPercent`, `experimentVersion`, the arm assignment and
  the `holdout` send status. The send row keeps `copyVersion` and `copySource`,
  so the later PR and the stats know which wording was sent. Reason: a
  comparison needs a few hundred `sent` rows per arm before it says anything, so
  it adds work now and gives nothing until well after launch. Rejected: keeping
  it in 1B. This supersedes the A/B, holdout and variant-weight lines above;
  spec task 7 is now "Settings".
- 2026-10-29, owner: each plan 1B task is committed as soon as its review passes
  (author salem, no co-author trailer, no push).
- 2026-10-29, plan 1B pre-flight: `apps/food-waste-backend/.env.example` is a
  tracked template with no secrets. Plan 1B Task 8 changes its one stated queue
  total (48 -> 49) by a blind substitution, proven by
  `queue-concurrency.spec.ts`. The gitignored `.env` and `.env.local` stay
  unread.
- 2026-10-30, plan 1B design decisions, each with the alternative it rejected:
  - Settings and the admin's wording live in an append-only
    `notification_engine_settings` collection, one row per save (`version`
    unique), so rollback and history are a read. Rejected: `SystemConfig`, a
    single mutable document with no history.
  - One stored wording per locale. The later A/B PR reads the stored `title` /
    `body` as variant A, and each send row keeps `copyVersion` and `copySource`.
    Rejected: storing variants now (owner, 2026-10-29).
  - Each send row's device record keeps the device platform, so the outcome
    stats can split by platform without joining preferences that may have
    changed since.
  - The ledger has one deadline field, `nextAttemptAt`, for every waiting state
    (lease end, held, retry). One `send_due` index and one sweep query serve all
    of them. Rejected: a separate time field per state.
  - Retries go to explicit targets (`retryTokenHashes`): only the devices whose
    last answer was "not now". Rejected: resending to every device, which could
    show the push twice.
  - A Bull delayed job makes each due time punctual, and a five-minute sweep
    re-queues what a lost job missed and closes rows a crash left in
    `dispatching`. Rejected: the sweep alone (up to 5 minutes late) or the job
    alone (a lost Redis job is never sent).
- 2026-10-30, owner, plan 1B Task 4: the save-time guard refuses bidi isolates
  (U+2066-2069) in admin text. The send-time check still allows the renderer's
  own isolates around the shop name.
- 2026-10-30, owner, plan 1B Task 4: the renderer claims a discount only when
  the old price is above the new one. This is a second guard behind the facts
  loader. Later (final review, F6), it compares the prices as they print, so
  1.115 vs 1.11 prints no old price.
- 2026-10-30, owner, plan 1B Task 7: a send row on which any device may have
  shown the push ("may have shown": an ambiguous answer, or a dispatch timeout)
  ends `unknown: ambiguous` for every outcome other than `sent`. It keeps its
  send key and its cap place. Reason: a second push for the same comeback, or a
  push over the daily cap, is worse than one missed. Rejected: releasing on
  `skipped` / `failed`.
- 2026-10-30, owner, plan 1B final review: a settings read failure fails closed.
  No send goes out under defaults; the row is left for the sweep, and Sentry is
  told. The admin GET routes and the settings writes answer 503
  `NOTIFICATION_SETTINGS_UNAVAILABLE`. An empty store (nothing ever saved) still
  reads as version 0 defaults. Rejected: sending under the code defaults.
- 2026-10-30, plan 1B final review fixes:
  - A cap place belongs to a send, not to a worker: `promotionalCount` is
    replaced by `promotionalSends`, the send ids holding a place that Tunis day.
    Taking it again is a no-op, and giving it back removes only that send.
    Rejected: a counter, which a stale worker could raise and a crash could
    leak.
  - The engine hands `dispatch` its own target list, so a token registered
    between the check and the dispatch gets nothing from that send.
  - `send_due` becomes `{ nextAttemptAt: 1, _id: 1 }`, so the sweep pages
    through every due row in order.
  - `consumer` is the only role that is prompt-eligible. PUT consent from any
    other role answers 403 `NOTIFICATION_CONSENT_CONSUMERS_ONLY`.
  - Owner, 2026-10-30: from plan 1C on, the work runs lean. Plans are short
    (decisions, acceptance, cases), there is no per-task reviewer, the four
    lenses run once per plan, and the slow gates run once, with a timeout and an
    exit check. Reason: 1B spent two days, mostly on a 10,000-line plan, review
    loops, and a test run that hung for 5h40m. The final lenses found the real
    bugs.
- 2026-10-30: plan 1B's commit messages say "48 to 49" for the queue total. That
  is the sum over every queue; the notifications queue went from 3 to 4. Commit
  d370b7ff says "once per device", which means never again to a device that may
  have shown it: transient answers are retried, up to `MAX_DISPATCHES`. History
  is not rewritten.
- 2026-10-30, plan 1B gate passed after the final review fixes (`39166aea`):
  - check:ts, lint, format, docs and the backend unit suite (4,763 passed) exit
    0; mobile release bundle and knip passed in the first gate run.
  - `test:db:local`: 131 of 134 suites; the other 3 are the Redis suites, which
    fail on the local password-less Redis and pass 50/50 on a throwaway Redis
    at 6380. Jest does not exit by itself after the full run (open handles); the
    run is stopped once its summary is printed.
  - Indexes on a scratch database: `verify:indexes:strict` reports 0 missing, 0
    mismatched, 0 extra. `send_due` is now `{ nextAttemptAt: 1, _id: 1 }`; the
    release step adds it on deploy, and the old `send_due` never shipped.
  - Stryker, unit run: 96 survivors in `src/notifications`; 81 killed by new
    tests, 3 already covered, 12 equivalent (each reason in the plan's survivor
    report). The real-MongoDB Stryker run does not finish within a timebox (as
    in 1A); the fix waves proved each new line by hand-mutation.
  - Spec tasks 4, 5, 6, 7 (settings) and 9 are done.
- 2026-10-31, plan 1C decisions (episodes, waves, outcomes; commits `27d8fc2b`,
  `c8200d68`, `8920d207`, fixes `03150c4a`):
  1. The code lives in `notifications/engine/messages/favorite-back/episodes/`,
     not `favorites/offer-back/`. Rejected: `FavoritesModule` depending on the
     engine for one message type, risking a module cycle.
  2. One one-minute task (`FavoriteBackComebackTask`, slot `30 * * * * *`, one
     lock) runs discovery and then the waves, with one settings read per tick
     shared by both. Rejected: two crons, two slots and two locks for one flow.
  3. The flag-off cutoff is `notification_engine_state` (`_id: 'favorite_back'`,
     `flagOffSeenAt`):
     - every tick with the flag off sets `flagOffSeenAt`;
     - with the flag on, the lookback floor is `max(now - 24 h, flagOffSeenAt)`;
     - an open episode whose comeback is older than `flagOffSeenAt` ends
       `flag_off`, so turning the flag off and on drops the backlog.

     Rejected: an env var set by hand, and a first-seen-on time.

  4. "Last told" comes from `notification_sends` (index `send_user_sent`,
     `{ userId: 1, type: 1, sentAt: -1 }`, partial on `sentAt`). An `unknown`
     row counts as told (it may have shown). Rejected: a field on the preference
     document, which would be a second source of truth.
  5. Planning spends wave places only on people dispatch would send to. One
     shared source for each rule (`favorite-back-recipient.check.ts`,
     `capFullOn`) is used by both planning and dispatch, and one 18-row parity
     table drives both sides. The rules:
     - consent;
     - an ACTIVE consumer;
     - not the owner;
     - the master push switch and the offers channel;
     - a live device that is not OS-denied;
     - no open order on the offer;
     - daily cap not reached.
  6. Stop rules, in order:
     - flag_off / type_disabled;
     - not_orderable;
     - pickup_ending;
     - shop_inactive;
     - invalid_facts;
     - max_waves;
     - nobody_left;
     - wave_failed, after 5 failed runs in a row.

     `offer_inactive` was dropped: `isOrderableNow` already requires `isActive`
     and ACTIVE, so a hidden offer stops as `not_orderable`. No wave is planned
     inside quiet hours: `nextWaveAt` moves to their end, so waves keep their
     spacing. The wave lease is renewed before each plan, and a planner that
     lost it plans no one more. A resumed wave counts every row its crashed run
     left.

  7. Owner, 2026-10-31: a purchase counts on payment, not on creation. The event
     is `order.purchased`, emitted once and after commit:
     - by `OrdersService.create` for a cash order: pickup at RESERVED, the
       pickup chain's confirmed state; delivery at CONFIRMED;
     - by `KonnectOrderService.handleOrderWebhook` when the payment commits.

     An unpaid, failed, expired or cancelled-before-payment order never credits.
     A second webhook credits nothing. The 3-hour window is measured from the
     order's `createdAt`. The latest sent row in the window is credited, and
     only if it has no purchase yet, so a replay never credits an older push.
     Rejected: counting orders placed, and counting then reversing.

  8. Owner, 2026-10-31: turning off the offers channel's push counts as an
     opt-out (`push_disabled`, within 24 h), like the master switch. Both are
     one atomic write that reads the old value back and emits on a real
     `true -> false` only.
  9. An open is kept for the user's own row in dispatching, retry_wait, sent or
     unknown, since a tap proves the push was shown. It counts toward `opened`
     only for a row that is or becomes `sent`. Planned, held, skipped, failed,
     and another user's row answer 404. Other outcomes stay on sent rows.
     `unknown` rows stay outside every rate.
  10. Stats (`notification_stats`, TTL 24 months):
      - `day` is the Tunis date stored as a UTC-midnight Date;
      - sent rows and their outcomes count on the day of `sentAt`; other ends
        count on the day they ended;
      - a failed increment is logged, never thrown.

      `GET /admin/notifications/engine/stats` allows at most 92 days, counting
      both ends.
- 2026-10-31, plan 1C gate (post-fix run, `03150c4a`):
  - build:deps, check:ts, lint, format, docs, knip and the mobile release bundle
    all exit 0.
  - Unit: 4,951 passed; `minPassedTests` raised to 4,951.
  - `test:db:local --forceExit`: 140 of 143 suites. The other 3 are the Redis
    suites, which pass 50/50 on the throwaway Redis.
  - Indexes on a scratch database (361 declared, incl. `episode_key`,
    `episode_due`, `episode_ttl`, `stat_key`, `stat_ttl`, `send_user_sent`):
    `verify:indexes:strict` reports 0 missing, 0 mismatched, 0 extra.
  - Stryker, unit run on `wave-order.ts`, `tick-settings.ts` and
    `engine-stats.dto.ts`: 3 survivors, all equivalent. Two ids in one wave are
    never equal (`<` vs `<=`), and `ceil(0 x n)` is 0 (`<= 0` vs `< 0`). The
    real-MongoDB code was proved by red-first tests and by breaking it by hand.
  - Lenses, run once over `cb78a493..HEAD`: edge 14, deletion 0, claims 5,
    verification 10. All were fixed in one wave (`03150c4a`) or recorded below
    as open questions 24-27.
  - Spec tasks 2, 8 and 10 are done.
- 2026-10-31, owner rulings after the 1C gate. These supersede decision 7 above
  and answer open questions 24, 25 and 26:
  - **Pickup purchase.** It counts when the customer pays and confirms with the
    merchant's code, not at placement.
  - **Two metrics.**
    - Attributed orders: an order created within 3 h after a push.
      `order.created` is emitted after commit for every order, including
      PENDING_PAYMENT. It credits the latest push for its offers in that window,
      once (unique partial index `send_order`), as after_open or without_open.
    - Successful purchases: an attributed order that is completed and paid.
      `order.completed` checks this through `PaidCompletionCheck`:
      - pickup: confirmed with the code (PICKED_UP / COMPLETED) and PAID;
      - delivery: DELIVERED, plus PAID for online, or a door record collected in
        full for cash.

    `order.refunded` (the Konnect admin refund, the cash in-person refund)
    records `purchaseReversedAt` and the `purchaseReversed` counter once, never
    as a decrement, so the purchase rate is net. No path cancels an order after
    completion. `order.purchased` is retired.

  - **Muting one offer** (the favourite's `preferences.pushNotifications`
    false). Pushes about that offer stop: dispatch skips it as `offer_muted`,
    and planning leaves the person out, through one shared rule. The favourite
    stays saved. Muting is never an opt-out or a removal, and the stats do not
    move.
  - **Unpaid online orders.** `PATCH /orders/:id/status`, for a merchant or an
    admin, refuses an online order in PENDING_PAYMENT unless its payment is
    verified (PAID): `ORDER_PAYMENT_NOT_VERIFIED`, in en / fr / ar. A
    conditional write closes the race between the check and the update. Payment
    status and order status stay separate fields. Cash orders are unaffected. A
    PENDING_PAYMENT order that is already PAID can still be confirmed by hand.
  - The gate after these rulings (`a2a20681`):
    - build:deps, check:ts, lint, format, docs, knip and the mobile release
      bundle all exit 0.
    - Unit: 5,017 passed; `minPassedTests` raised to 5,017.
    - `test:db:local`: 143 of 146 suites. The other 3 are the Redis suites,
      which pass 50/50 on the throwaway Redis.
    - `verify:indexes:strict` on a scratch database: 362 declared (adds
      `send_order`), 0 / 0 / 0.

- **2026-10-31, before plan 2 (owner: "fix the route first"):
  `PUT /favorites/:id` changes only the preferences it is sent** (open question
  29). Each preference is `$set` by its own path (`preferencePaths` in
  `favorites.service.ts`); a list (`preferredDays`, `preferredTimes`) is still
  replaced as a whole, and `{}` changes nothing. The keys are safe as paths
  because the global pipe refuses any the DTO does not declare. Red first: 5 of
  6 new cases in `favorite-write-guards.integration.spec.ts` failed on the old
  code (muting reset emailAlerts, days, times and distance to their defaults).
  Rejected: the mobile app sending the full preferences object (two concurrent
  saves would overwrite each other, and every future client must remember it); a
  separate mute route (a second write path for one field, when the PUT already
  exists and nothing calls it today). `addFavorite` still sets the full object
  on an add or re-add: that is a new favourite's starting settings, not an edit.
- 2026-10-31, owner: the consent sheet is concept B (three promises), with five
  fixes from a best-practice check (Android permission guidance, Apple 4.5.4):
  the title names every saved offer, not "it"; "Not now" is a full-size outlined
  button; "Next, your phone will ask you to allow notifications" only when
  Android's dialog will appear; a "Don't allow" in that dialog just closes the
  sheet (the "Open settings" state only when the phone was blocking before
  "Yes"); closing the sheet counts as "Not now". Rejected: A (shows an example
  push; tallest, scrolls at the largest text in fr and ar, and the example can
  differ from the real push); C (shortest; one-line promise, the side-by-side
  buttons wrap in fr at the largest text). Plan:
  `.superpowers/sdd/2026-10-31-notification-engine-2-mobile/PLAN.md`.
- 2026-10-31, plan 2: the per-offer mute sits on OfferDetails (where the push
  lands), shown when the offer is saved and consent is granted. It needs the
  favourite's id, so `GET /favorites/check/:type/:itemId` also returns
  `favoriteId` and `pushNotifications` (additive). Rejected: the mute on the
  Favorites list cards (the shared OfferCard would carry a control only one list
  uses); the app paging through `GET /favorites` to find the id.
- 2026-10-31, open question 34 (senior engineer's brief, owner: best practice
  always): per-device Offers-channel awareness on Android. A native read of
  `tftw_offers` (app-wide, channel `IMPORTANCE_NONE`, blocked group on API 28+;
  LOW/MIN count as on; a missing channel is `unknown`, never `enabled`; API < 26
  `unsupported`) rides the existing device registration as `offersChannel`,
  checked at server time, accepted only from Android. A device whose Offers
  channel is `disabled` within 30 days is not targeted and takes no wave place;
  `unknown`, `unsupported`, missing and older reports stay eligible; order
  pushes never read it. New skip reason `channel_off`; `os_denied` keeps its
  meaning. Settings keeps the in-app switch and shows the phone state with "Open
  phone settings". Rejected: permanent exclusion (a re-enabled phone the app
  never reopened would be dropped forever); the phone's clock for the check
  time; folding it into `os_denied` (changes a metric). Design:
  `.superpowers/sdd/2026-10-31-notification-engine-2-mobile/CHANNEL-AWARENESS.md`.
- 2026-10-31, reversal of the line above's design note "app-wide off reported as
  channel `disabled` (reason `app`)": the review found that with a stale
  `granted` on the server it turned an app-wide block into `channel_off`, and a
  cached reading could show the channel notice for an app that is off entirely.
  The report now carries the channel's own state, and the native read returns
  `appEnabled` beside it; the app-wide block stays osPermission's fact. Fix
  wave: `channel-fix-wave.md` in the same folder.
- 2026-10-31, release order (hard): the API with
  `AddDeviceTokenDto.offersChannel` is deployed BEFORE any app build that sends
  it. The global ValidationPipe has `forbidNonWhitelisted: true`, so an older
  API answers 400 to the whole registration and that phone gets no push at all,
  orders included. The same holds for an API rollback after the app is out.
  Rejected: the app retrying without the field on a 400 (a workaround that hides
  a broken rollout).
- 2026-11-01, owner choice (after open question 37): the consent answer is
  optimistic. "Yes, tell me" no longer waits on the PUT: the cache takes the
  answer at once (`useDecideFavoriteBack` onMutate, read cancelled first), the
  sheet moves on with the phone steps only, and a failed PUT puts the earlier
  consent back with "Could not save your choice. You can turn it on in
  Settings." Rejected: a hard 3 s cap with the spinner (slow networks fail
  answers), and an on-phone outbox (most code, and the server would need the
  client's answer time as evidence). DESIGN.md §15.3 allows optimistic for an
  action that practically cannot fail; a consent is not a payment.
- 2026-11-01, Settings loading: per DESIGN.md §15.3 a wait under 300 ms shows
  nothing (`useShowAfterDelay`, `SkeletonReveal`: the skeleton holds its place
  invisibly, so nothing moves), and the saved-offers row shows a switch skeleton
  instead of a spinner. Profile prefetches the preferences and (consumers) the
  consents on focus, so Settings usually opens with data.
- 2026-11-02, owner: backend and mobile code confirmed on master (backend
  `check:ts`, mobile and web `type-check`, 965 notifications and favourites unit
  tests; the live API runs `22527d21`, which holds the engine).
  `FEATURE_FAVORITE_BACK` is `true` on Render (owner). The web admin (task 12)
  is concept A (Rules and Performance as two more tabs on
  `/admin/notifications`), with concept B's phone preview inside the wording
  dialog, and P1 (KPI row and daily table) for Performance. Rejected: B as a
  separate page (two places called notifications), C's draft-review-publish step
  (an extra step on every save). Plan:
  `.superpowers/sdd/2026-11-02-notification-engine-3-web-admin/PLAN.md`.
- 2026-11-02, owner ("fix ... using best practice"): open questions 42-44
  closed. Unsaved changes became a design-system pattern (DESIGN.md §15.6, §20
  event) rather than a fix in one dialog: a dirty dialog turns its footer into
  "Discard your changes to ...?" (no modal on a modal, §13.5); leaving the page
  asks in a modal; reload and tab close use `beforeunload`. One store
  (`lib/unsaved-changes.ts`), one prompt (`<UnsavedChangesGuard>`), held at the
  one router the app uses (`useRouter` from `@/i18n/routing`) and at link clicks
  on `window` before Next.js sees them. Rejected: `Link onNavigate` per link
  (every Link in the app would need it), wrapping `Link` (it would turn the
  marketing server pages' links into a client wrapper), the
  `next-navigation-guard` package (a new dependency patching the router), and
  `cacheComponents` (keeps page state across navigation, but is an app-wide
  rendering change). Browser Back / Forward stays unheld (§19-E52). The render
  rules and `OFFER_NOT_FOUND` moved to `@foodwaste/shared`
  (`NOTIFICATION_RENDER_RULES`, `NOTIFICATION_PREVIEW_ERROR_CODES`); the
  backend's `checkNotification` is typed to return only render rules, and the
  preview code list is in `shared-error-codes.spec.ts`.
- 2026-11-02, after the deletion and verification lenses on the unsaved-changes
  work: sign-out asks inside `useAuth().logout` (the only sign-out the hook
  offers) instead of at each of the three buttons, and both language switchers
  share one guarded switch, so no caller can skip the question. A confirmed Back
  / Forward that lands on the same page holds the dirty form again (`popstate`
  resets the guard's "leaving" state). Resetting a stored override that holds
  the default's own text counts as a change (`wordingChanged`), so saving can
  remove it. Rejected: leaving default-text slots out of the save payload (the
  backend refuses a slot written in some locales but not all,
  `NOTIFICATION_COPY_LOCALE_MISSING`, so an admin who types the default into one
  locale to complete a slot would be refused). The wording dialog stays open
  over another tab after "Keep editing" or a failed save: it is the admin's open
  form and closes only on their answer. `AppLaunchModal` moved its close button
  to the logical `end-lg`, which the dialog's new `end-4` needs in Arabic.
- 2026-11-02, follow-ups to the unsaved-changes work. Back / Forward is now held
  where the browser can cancel a traversal: the Navigation API's `navigate`
  event (Chromium cancels one, checked in Playwright's Chromium for both
  `history.back()` and a toolbar Back after typing; MDN calls it unimplemented,
  Firefox and Safari untried, so they stay unheld, §19-E52 narrowed). Rejected:
  a sentinel history entry (works everywhere, but a confirmed link leaves a
  duplicate entry that makes a later Back do nothing, and it clears Forward
  history the moment a form turns dirty). A form saved or undone while the
  question is open now lets the waiting navigation go ahead
  (`release(id, 'clean')`); a form that unmounts still drops it (`'gone'`): the
  hook tells them apart by an unmount marker whose cleanup React runs before the
  hold's. The two Dialogs became one: `@foodwaste/ui` carries the logical
  placement (`end-4`, `sm:gap-sm`, `sm:text-start`, `closeDisabled`,
  `closeLabel`) and `apps/web/src/components/ui/dialog.tsx` re-exports it, so
  the 21 web imports stay as they are (open question 45).
- 2026-11-02, outside this plan, found from an owner report: the admin offer
  list hid every featured offer ("Active offers: 1" in the stats, no row under
  Active or All statuses). Both ValidationPipes run on a route with
  `@Query(strictValidation())` (the global one first; the comment saying the
  route's pipe replaces it is wrong), so every `@Transform` sees its own output.
  `featured`'s `value === 'true' || value === true` turned the `undefined` the
  first pass left into `false` ("featured excluded"); the public searches'
  `value === 'true'` turned a real `true` into `false` (`isFeatured`,
  `isVerified`, `acceptsReservations`, inverted filters). Every query boolean
  now goes through one `@QueryBoolean()` (`common/decorators`), and
  `test/security/transform-idempotence.spec.ts` runs every `@Transform` in `src`
  on its own output. Rejected: dropping the per-route pipe (it carries the
  stricter options those routes chose; removing it is its own change, open
  question 46).
- 2026-11-02, after the edge-case and verification lenses on those two entries:
  `@QueryBoolean()` now applies `@IsBoolean()` itself. Four fields had none
  (`includeDetails`, `isVerified`, `acceptsReservations`, `isFeatured`), so
  `?isFeatured=maybe`, once read as `false`, reached the services as a truthy
  string; it is now a 400. The spec finds every query boolean by its transform,
  holds the list (dropping the decorator from a field fails it) and drives each
  through both pipes. `parseBooleanValue` (offer body) keeps an explicit `null`
  as `false`, so a PATCH sending it still clears the flag; only an absent value
  stays absent. The wording dialog lets the page go as clean before it closes on
  a successful save, so a navigation asked during the save goes ahead instead of
  being dropped with the unmounted form. A confirmed step resets the guard's
  "leaving" only when it lands back on the page it left, not while Next.js
  renders another page. Kept as they are: a Back pressed while the question is
  open replaces the navigation it was asking about (the latest request wins, as
  a link click already does), and a draft dropped by the stale-version refusal
  lets a waiting navigation go ahead (the user asked to leave, and the draft is
  gone either way). Not covered by any automated run: the Playwright specs
  (`test:visual`, local only), which are the only check on the dialog's logical
  placement and on Back / Forward in a real browser.
- 2026-11-06, task 13 lenses. Every plan had its review except the
  no-visible-wait commits (`9aff6e20`, `75563242`: the consent and Settings
  optimistic saves, the skeletons, pull to refresh), so the four lenses ran on
  those. One fix wave, each fix red first and hand-mutated:
  - Consent writes share one mutation scope (PUTs in the order given),
    `retry: 0`. A rollback, or the server's answer, is written only while the
    cache still holds what the answer wrote (by reference), so a sign-out's
    `queryClient.clear()` stays empty and a later answer is never overwritten; a
    read landing during the PUT gives way to the server's answer. Rejected:
    timestamps or snapshot ids (the scope already orders the writes).
  - `OWN_ERROR_UI_META` turns off the global mutation toast for a caller that
    says its own failure (two toasts before). It also drops the offline banner
    for that save; the caller's toast replaces it.
  - A PUT answer without `favoriteBack` is a failed save (one
    `requireFavoriteBack` for the read and the write).
  - The sheet's "yes" still runs the phone steps at once (owner rule, no visible
    wait); a failed save closes the sheet instead of leaving a "You're signed
    up" face, and the toast shows after the sheet is gone. The OS permission is
    still asked and reported after a failed save: the report states the phone's
    real permission and the intent was yes. This retires the old "no request on
    a failed yes" assertions on purpose.
  - Settings: the switch stays disabled while its save runs (Heroes Wall
    pattern, now tested); Android's dialog is asked at once beside the PUT, not
    after it; no toast or mirror after unmount; the OS-off notice waits for the
    save. One reveal clock (`useSkeletonReveal(since)`) so the switch skeleton
    never blinks back to blank; the reveal is spread on each skeleton's root.
  - Offline with nothing cached, Settings and Favorites show their error state
    with Retry (a paused query is neither loading nor failed in v5); Favorites
    no longer says "No favorites".
  - `spinnerAllowlist.test.ts` also counts `loading` on `*Button`, `Avatar` and
    `Card`; 23 files pinned (open question 48).
  - A failed "Not now" stays only logged (the server asks again); the comments
    and `performance.md` that claimed a toast now say so.
  - Not fixed: a 403 `NOTIFICATION_CONSENT_CONSUMERS_ONLY` has no branch (both
    callers render for consumers only; the generic failure toast is right).
  - The spec's `NotificationPolicy` is not one class: eligibility and the send
    key live in `notification-engine.service.ts`, caps in
    `promotional-cap.service.ts`, quiet hours in `quiet-hours.ts`. Step 2
    mutates those three, `orderable.util.ts` and `wave-planner.ts`.
- 2026-11-07, owner, on open questions 47-49 ("fix those"):
  - **47, cause:** `scripts/mongo-init.js` (Docker only; production never ran
    it) created its own indexes, three of which contradicted the schemas. The
    block is gone: the schemas are the only source. Migration `20261106-01`
    converges a database that has the stale shape and leaves a right one
    untouched. Uniqueness holds at every step: email goes through a bridge index
    `{email, deletedAt}`, because MongoDB refuses a second `{email}` index with
    the same filter; the review rule is built before `orderId_1` is dropped.
    Rejected: a reset of local databases (leaves any other stale copy failing).
    The audit and the release step now pair by name, then by key, and share one
    set of helpers in `index-plan.ts`.
  - **Phone (found by 47, owner decision):** one account per **verified**
    number. Unverified numbers may repeat, so typing someone's number cannot
    block them; a number change clears "verified". Rejected: unique always
    (anyone can block a number), not unique (the schema's old comment claimed a
    rule nothing held). Enforced by the partial unique `one_verified_phone`; the
    migration keeps the flag on the oldest account of a duplicate and unverifies
    the rest, keeping their numbers. Numbers are validated and written as E.164
    on PATCH. A restore whose number was verified meanwhile comes back
    unverified.
  - **Owner, same day: no SMS provider yet.** The number is only collected;
    orders need a number, not a verified one. `SMS_ENABLED` stays false, so the
    index is dormant until a contract exists, and repeats pass everywhere today.
  - **Owner, same day: a number asked for at checkout entry only saves it** and
    stays on checkout (`orderWaiting`). Before, saving it placed the order with
    nothing reviewed: the mount prompt (`3d1e3987`) reused the callback written
    for an order refused for the number. That refused order still goes through
    on save, since its confirm was tapped. Rejected: keeping the auto-placement.
  - The sheet shows the server's reason for a refused number. The error copy's
    example `+21612345678` is itself invalid in Tunisia, so it is now
    `+21620123456` (catalog and mobile, en / fr / ar). The API docs' example in
    `user.controller.ts` and `openapi.json` still has the old one (question 51).
  - **48:** no button spinner is outside the rule. "Yes, tell me" and Checkout's
    retry lost theirs (the first waits only on the phone, the second is the
    skeleton); the rest keep theirs under a named category in
    `spinnerAllowlist.test.ts`, and `performance.md` lists the categories. A
    refused account deletion now says so; Retry and Reset have their own busy
    state.
  - **49, cause:** the sheet was offered with the master push switch off, where
    the engine sends nothing, so "yes" promised alerts that never come. One rule
    now (`masterPushOn`) for the consent read and the recipient check. Rejected:
    only rewording the toast (the promise would stay false); "yes" turning the
    master on (it would re-enable every other category).
  - **Found while settling 48, not in any lens:** in a production build
    `showAlert` showed a toast and ran the first non-cancel button 4 s later, so
    the "Delete account?" confirmation closed the account with no tap (an admin
    can restore it for 30 days), and MFA's "cancel?" went back to Login on its
    own. Dev and staging use the native dialog, so no test saw it. A question is
    now a native dialog in every build and nothing runs on a timer. **The build
    on the Play Store still has this until the next release.**
- 2026-11-07, owner: the mutation step (task 13, step 2) is skipped for this PR.
  It grades the tests and finds no app bug, each fix of this wave was broken by
  hand and its test failed, and `testing.md` already makes the whole-file engine
  run a monthly local job. Cost: no measure of the engine tests' other blind
  spots until that run. Rejected: holding the delete fix for a run of hours.
- 2026-11-07, owner: versionCode 110 is in production and was built from
  `feat/order-handover-code`: its delivery screen needs a code the production
  API does not have, and it still closes an account with no tap. No real users
  yet, so the next build is 111 from master once this branch is merged and the
  API is deployed. Handover ships later, API first.

## Open questions

1. Non-blocking: should a merchant undoing a cancel, reactivating a cancelled
   offer, or un-hiding an offer count as a comeback? Today: no.
2. Non-blocking: a "new offer from a shop you saved" message needs shop
   favourites, which neither app writes today.
3. RESOLVED 2026-11-06 (owner: the Arabic notification copy is done). Was:
   blocking for release, a native speaker reviews the Arabic copy.
4. DEFERRED 2026-11-06 (owner: skip iOS for now; nothing in this file blocks on
   it). Was: blocking for an iOS release only: iOS needs its own device gate
   (APNs, permission prompt, the sheet); the AASA Team ID is still a
   placeholder.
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
18. Plan 1C (non-blocking): `MESSAGE_CATALOGUE` is read only by the routes spec;
    the engine imports `favoriteBackMessage` and its loader, check and composer
    directly. A second message type needs engine wiring (dispatch by catalogue
    entry) as well as its catalogue entry.
19. Plan 2 (mobile): the push prints prices with `formatOfferPrice`, while the
    mobile offer screen builds prices inline. Mobile adopts `formatOfferPrice`
    so the push and the screen cannot disagree.
20. Owner, non-blocking: merchant shop names carrying links, "FREE", capitals or
    emoji reach the push unguarded (they are shown everywhere in the app
    already). Guard them in the push, or not?
21. Plan 2 (consent sheet UX): PATCH `channels.offers.push` and the stored
    consent can disagree; the prompt stays eligible while global push is off;
    `first_save_sheet` is accepted when the user is not prompt-eligible.
22. Plan 1C stats: a row's `capDay` means "held a place that day" only for rows
    that sent or kept a place; read `promotionalSends` / the status, not
    `capDay` alone.
23. Plan 1C: no stats reader of `favoriteBackConsentOf` exists yet; the stats
    must use it rather than a second mapping.
24. Non-blocking (noticed in plan 1C): setting one favourite's
    `preferences.pushNotifications` to false emits no event, so it is neither an
    opt-out nor a favourite removal in the stats. Count it, and as what?
25. Owner, non-blocking: a credited purchase that is later cancelled or refunded
    keeps its credit. Cash pickup is credited at placement (RESERVED, the pickup
    chain's confirmed state), not at handover (PICKED_UP). Cash delivery has no
    real-MongoDB test of its own.
26. Noticed in plan 1C, outside its scope: `OrdersService.updateStatus` lets a
    merchant or an admin move an order from PENDING_PAYMENT to CONFIRMED with no
    payment. It is not credited as a purchase, but it confirms an unpaid online
    order.
27. Non-blocking: a tap on a row re-claimed into `processing` answers 404,
    though the push was shown; the open is lost.
28. Answered 2026-10-31 (plan 1C): 13 (the sweep is a 24 h lookback
    de-duplicated on `{offerId, seq}`; planning and dispatch re-check
    `isOrderableNow`, deletion and the shop; a spec asserts the sweep reads
    through `offers_comeback_at`), 22 (the stats read the row's status and
    outcome fields, never `capDay`) and 23 (the stats key on the send rows,
    which dispatch writes only after `favoriteBackConsentOf`; there is no second
    mapping).
29. Plan 2 (mobile): `PUT /favorites/:id` replaces the whole `preferences`
    object, so a body carrying only `pushNotifications` resets the others to
    their defaults (seen in a probe: maxDistance 12 -> 5, emailAlerts false ->
    true). The mute control must send the full preferences, or the route moves
    to a dotted `$set`. Fixing the route is the better choice.
30. Owner, non-blocking: a cash delivery collected short, and legacy pickups
    whose `paymentStatus` is HELD, are not counted as successful purchases.
    Konnect has no refund webhook; refunds come from the admin and in-person
    paths only.
31. Non-blocking: the `'order.completed'` and `'order.refunded'` event names are
    string literals in the emitters and in the donation and loyalty listeners.
    Move them to shared constants, as `FAVORITE_REMOVED_EVENT` was.
32. Answered 2026-10-31: 29 (the route now changes only the preferences it is
    sent; see Decisions). The mobile mute control sends
    `{ preferences: { pushNotifications } }` alone.
33. Plan 2, owner (non-blocking for the build): the app still asks Android's
    notification permission right after sign-in (`App.tsx`, for order updates).
    The spec says the permission is asked only after the sheet's "Yes". Keep the
    sign-in ask, or move it to the moment it is useful (the first order: "we'll
    tell you when it's ready")? Until answered, the sign-in ask stays and the
    sheet handles every state it leaves (granted, askable, blocked).
34. Being answered 2026-10-31 (see Decisions, Offers-channel awareness). Plan 2
    lens 1 (non-blocking): a user who mutes only the "Offers" channel in Android
    settings still reads as `granted` (react-native-permissions checks the
    app-level permission, not a channel), so the engine counts those pushes as
    delivered and Settings shows no notice. Seeing it needs a small native read
    of `NotificationManager.getNotificationChannel("tftw_offers").importance`.
35. Answered 2026-10-31 (owner: "do the best practice always"): 33. Android's
    notification permission is no longer asked at sign-in. It is asked only
    after an action that needs it: the sheet's "Yes" (saved offers) or the first
    order ("we'll tell you when it's ready"). Follows Android's guidance (ask in
    context, from a user action). A user who never orders or saves is never
    asked and has nothing to be notified about.
36. Plan 2 (non-blocking): phones upgrading from a build without the device
    registration marker get the signed-out cleanup only after they register
    once; a legacy logout (token without a session id) revokes the token before
    the device DELETE, so the server prunes that device on its next send
    instead. Both are covered by the local FCM `deleteToken`.
37. Device pass 2026-11-01 (non-blocking, unproven): on the OPPO (old dev APK,
    production API) the sheet's "Yes, tell me" stayed in its saving state for at
    least 30 s (tap 12:34:56, still spinning at the 12:35:25 screenshot, a scrim
    tap at 12:35:42 ignored). The consent did end `granted`. Every native read
    after the PUT always settles (`NotificationChannelsModule` resolves or
    rejects; Android 11 skips the dialog), so the wait was the PUT: 10 s
    timeout, plus one refresh-and-retry after a 401, so up to ~30 s. No JS log
    reaches logcat or Metro on this build and the server does not log consent
    writes, so the cause is not shown. Not reproducible on this account (granted
    cannot go back to "not asked"). If seen again: time the PUT (Sentry
    breadcrumb or a debug log) before changing anything.
38. Device pass 2026-11-01: `notifications-settings.yaml` green on the OPPO.
    With the Offers channel off, Settings shows the notice and "Open phone
    settings" lands on the channel page; on again, the notice goes away. The
    first runs proved nothing: `rightOf: "Allow notifications"` also matched the
    "Set to silent" switch, so the flow never turned the channel off.
39. Plan 3 (non-blocking): three hand-rolled toggles (admin settings, merchant
    establishment, merchant profile leaderboard at `profile/page.tsx:479`)
    predate `components/ui/switch.tsx` and still move their knob with
    `translate-x`, which points the wrong way in RTL. Move them to the component
    in their own change (DESIGN.md §13.17).
40. Plan 3 (non-blocking): the backend's wording violation messages name the
    slot by its code name ("The stockScarce wording in fr ..."). The web editor
    shows its own copy per code on the slot, so it never shows them; any other
    client reading `errors[]` would. Map the slot and locale params to words in
    the catalog, or keep the codes client-mapped.
41. Plan 3 (non-blocking): a settings version's `createdBy` is an admin id, so
    the history sheet shows the date and reason only. Showing who saved needs
    the API to return a display name.
42. RESOLVED 2026-11-02 (Decisions, last entry). Plan 3 (blocking for the
    wording UX, owner call): closing the wording dialog with unsaved changes
    discards them without asking. DESIGN.md has no unsaved-changes pattern, so
    adding one is a §20 governance event, not a local decision.
43. RESOLVED 2026-11-02 (Decisions, last entry). Plan 3 (non-blocking): a dirty
    Rules draft is guarded against reload and tab close (`beforeunload`) only.
    In-app navigation and a locale switch drop it silently; the App Router has
    no route-block API.
44. RESOLVED 2026-11-02 (Decisions, last entry). Plan 3 (non-blocking): the
    web's `PREVIEW_FAILURE_RULES` mirrors the backend `checkNotification` rules
    and the literal `OFFER_NOT_FOUND`; an unknown rule falls back to "other",
    but nothing catches the drift. Move both to `@foodwaste/shared` with a
    backend spec, per the error-code chain.
45. RESOLVED 2026-11-02 (Decisions, follow-ups entry). Plan 3 (non-blocking):
    `@foodwaste/ui`'s `DialogFooter` (used by `drivers/cash`) still spaces its
    buttons with `sm:space-x-2`, which has no gap in Arabic; the web's own
    `DialogFooter` now uses `sm:gap-sm`. Two dialog footers exist; one should be
    the source. A `packages/` change runs the whole CI, so it is left for its
    own change.
46. Non-blocking, backend: every route with `@Query(strictValidation())` (or
    `lenientValidation()`) validates twice, because the global pipe runs first.
    `lenientValidation()` is probably ineffective: the global pipe already
    refused unknown params with `forbidNonWhitelisted`. Decide whether the
    per-route pipes stay (the comment in `common/pipes/validation-pipes.ts` now
    says what happens).
47. RESOLVED 2026-11-07 (Decisions). Was: non-blocking for this branch, backend:
    `verify:indexes:strict` on the local database fails on 3 indexes outside the
    engine, which the release step also lists as "needs a migration":
    `reviews.orderId_1` (schema sparse, database unique), `users.phoneNumber_1`
    (schema sparse, database unique sparse), `users.email_1` (schema unique
    partial on `deletedAt: null`, database unique). Whether production has the
    same is not checked; the owner clears the production database at launch,
    which builds them from the schema.
48. RESOLVED 2026-11-07 (Decisions). Was: owner (non-blocking): 12 button
    spinners are pinned as "Outside the rule" in `spinnerAllowlist.test.ts`,
    among them the consent "Yes, tell me" (it covers only the phone's own steps
    now) and sign-out. Keep each with a reason, or replace it.
49. RESOLVED 2026-11-07 (Decisions). Was: non-blocking:
    `favoriteBack.answerFailedLater` points at the Settings switch, which is
    disabled while the master push switch is off; the copy does not say to turn
    that on first.
50. Owner, auth (non-blocking): sign out waits on `POST /auth/logout`, whose
    answer cannot change the outcome. It could run in the background like the
    device unlink, and the button would need no spinner.
51. Non-blocking: the API docs' phone example (`user.controller.ts`,
    `packages/shared/openapi.json`) is the invalid `+21612345678`. Fix it with
    the next `packages/` change, which runs the whole CI anyway.
52. For the SMS contract (non-blocking until then): the sheet sends no code and
    the order gate needs a number, not a verified one; revisit both. Verified
    numbers not in E.164 are invisible to the holder check
    (`normalize-phone-numbers.ts` exists); `sendPhoneVerificationCode` writes
    the number before sending, so a failed send leaves it changed and
    unverified; suspended and blocked accounts keep their verified number.
53. Non-blocking: driver and location-manager numbers are not normalised to
    E.164, and the admin `phone` alias on `PATCH /users/:id` is silently
    dropped.
54. Non-blocking: `OrderSuccessModal` shows its loading state only for a
    verified phone (`CheckoutScreen.tsx`), so with no SMS nobody sees it; the
    confirm button still spins. `checkout-design-c.md` records the back-swipe
    gap that follows.
