---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && test:db:local src/notifications
  && pnpm --filter @foodwaste/mobile type-check test
---

## Intent

One preference check decides every push, for the legacy `NotificationService`
path and the engine alike: the master push switch, then the category switch,
with explicit defaults for every category. A driver's job alerts get their own
category so a consumer-side answer cannot silence them.

## Constraints

- Today the legacy path (`notifications/services/notification.service.ts`,
  `checkUserPreferences`) reads only the global switches, and
  `ACCOUNT_NOTICE_TRIGGERS` bypass every preference. The engine reads
  `masterPushOn` / `offersPushOf`.
- `NotificationChannel` keys are stored in users' preference rows: keep
  `offers`; add, never rename.
- Email of an account notice (suspension, security) still goes out whatever the
  push switches say.
- GET never creates a preference row (2026-11-14): defaults are computed.
- Android channels: a new category that maps to a new Android channel needs
  `MainActivity.createNotificationChannel` and its name strings in `values` /
  `values-fr` / `values-ar` (registration chain).

## Tasks & Acceptance

- [x] One shared check (master, then category, defaults from one table) used by
      the legacy path and the engine. Spec drives both paths from one
      `describe.each` table.
- [x] Explicit defaults for every `NotificationChannel`, `leaderboard` included,
      and a new `driver_jobs` (push on).
- [x] `DRIVER_NEW_ORDER_NEARBY` maps to `driver_jobs`, not `offers`. Spec: a
      driver with `channels.offers.push: false` still gets a job alert.
- [x] Master push off silences account-notice pushes too (suspension, security);
      their email still sends. Spec: master off → no push, email sent.
- [x] The admin trigger route goes through the same check.
- [x] Unmapped trigger falls to a named default, not silently to `admin`; a spec
      lists every trigger with its category so a new one fails.

## Decisions

- **2026-11-18 - The master push switch silences account notices (owner).** "Can
  the master push switch silence an account notice, such as a suspension or
  security alert? Yes." Email stays the guaranteed channel for them (my
  recommendation in the team doc, not objected to).
- **2026-11-18 - Driver job alerts leave `offers`.** A driver who answered no to
  saved-offer alerts would otherwise stop getting jobs; drivers are
  admin-created accounts, so this is an internal correctness fix, not a product
  choice.
- **2026-11-22 - Every trigger has its own category (owner).** One explicit
  entry per `NotificationTrigger`, no grouped wildcard and no fallback:
  `order_updates` ORDER_CONFIRMED, PICKUP_READY, ORDER_COMPLETED,
  ORDER_CANCELLED, ORDER_DRIVER_ASSIGNED, ORDER_PICKED_UP_BY_DRIVER,
  ORDER_DELIVERED, SOCIAL_POST_DECIDED, DRIVER_ORDER_CANCELLED;
  `pickup_reminders` PICKUP_REMINDER_2H; `offers` NEW_OFFER_NEARBY,
  FAVORITE_BACK; `marketing` PERSONALIZED_PROMOTION, WEEKLY_NEWSLETTER;
  `security` SECURITY_ALERT and the six USER_STATUS_* triggers; `admin` the six
  ESTABLISHMENT_* triggers, ADMIN_BROADCAST, NEW_REVIEW; `leaderboard`
  LEADERBOARD_UNDER_ATTACK, LEADERBOARD_DETHRONED, SEASON_PRIZE_WON,
  SEASON_QUALIFY_REMINDER, PRIZE_CLAIMED; `driver_jobs` DRIVER_NEW_ORDER_NEARBY.
  New defaults: `leaderboard` push and email on, SMS off (what it got before,
  unchecked); `driver_jobs` push only. A spec walks every registered trigger.
- **2026-11-22 - Account notices obey only the master push switch (owner).** A
  category switch does not silence them; their email and SMS ignore every
  switch, as before. Rejected: master and category (no screen offers those
  category switches, and a suspension must not hide behind one).
- **2026-11-22 - An unknown trigger is refused (owner).** The admin trigger
  route answers 400 for a value outside `NotificationTrigger`; the service
  refuses an unknown trigger as a permanent failure (no retry), logged.
  Rejected: a named default category that still sends.
- **2026-11-22 - The category switch applies to every type (owner).** One rule:
  the type's master switch, then the category's switch for that type. Rejected:
  push only (two rules again). No app screen sets email or SMS category
  switches, so only values written through the API change an outcome.
- **2026-11-22 - What an absent value reads as.** No preference row: the new-row
  defaults (`defaultPreferenceFields`, what GET shows). A stored row whose
  master switch is not a boolean: the schema default (push off, email on, SMS
  off, as `masterPushOn` reads push). A category value that is not a boolean:
  the category's default from the one table. No row also means no device token,
  so no push can go out either way.

## Open questions

- Non-blocking (review 2026-11-22): a channel entry stored partly
  (`PATCH notifications/preferences` with `channels.<ch>: { push: false }`; the
  DTO checks only that it is an object) hydrates the missing types from the
  schema Map defaults (push and email on, SMS off), while the send check reads
  them from `CHANNEL_DEFAULTS`. They differ for offers email, marketing push,
  pickup-reminder SMS, security SMS and driver-jobs email. Fix: validate the
  channel entry (three booleans) or merge it with the stored one on write. No
  app writes a partial entry today.
- Non-blocking (review 2026-11-22): `security` holds only account notices, which
  never read a category switch (owner, 2026-11-22), so `channels.security` is
  stored and editable but read by no send.
- Non-blocking (review 2026-11-22): notification records filed before this
  change keep their old channel (unmapped triggers were filed under `admin`, the
  driver job alert under `offers`), so the admin channel breakdown mixes both
  filings until those records expire (30-day TTL). No migration.
- Non-blocking (review 2026-11-22, existed before): the admin routes take
  `target.userIds` / `segment` in the body and `checkUserPreferences` checks no
  one when the target has no single `userId`. Admin-only and unused by the apps.
- Non-blocking (review 2026-11-22): the season winner notice settles any
  preference refusal as `PUSH_DISABLED`, now also when only the leaderboard
  category is off (no app screen offers that switch).
- Non-blocking (review 2026-11-22): no app screen sets `driver_jobs` (the mobile
  preference type lists only offers and order updates); a driver can turn job
  alerts off only through the API, or with the master push switch.
- Non-blocking (review 2026-11-22): `preferences-openapi.spec.ts` now holds the
  channel enum and the trigger route's 400 to `openapi.json`; other enum blocks
  and error responses in the committed document still have no check.
