---
status: ready-for-dev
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

- [ ] One shared check (master, then category, defaults from one table) used by
      the legacy path and the engine. Spec drives both paths from one
      `describe.each` table.
- [ ] Explicit defaults for every `NotificationChannel`, `leaderboard` included,
      and a new `driver_jobs` (push on).
- [ ] `DRIVER_NEW_ORDER_NEARBY` maps to `driver_jobs`, not `offers`. Spec: a
      driver with `channels.offers.push: false` still gets a job alert.
- [ ] Master push off silences account-notice pushes too (suspension, security);
      their email still sends. Spec: master off → no push, email sent.
- [ ] The admin trigger route goes through the same check.
- [ ] Unmapped trigger falls to a named default, not silently to `admin`; a spec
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
