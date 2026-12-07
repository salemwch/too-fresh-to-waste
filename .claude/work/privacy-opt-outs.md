---
status: draft
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:db:local <the privacy specs>; mobile and web type-check and the settings
  screen tests
---

## Intent

The owner asked (2026-12-07, `close-open-work.md`) that the analytics, marketing
and location opt-outs work: a saved opt-out stops what it names. Today they are
stored and nothing obeys them, and no app can save them.

## What exists (read in the code, 2026-12-07)

| Opt-out          | Stored as                                                                                           | Default (schema, sign-up)             | Who writes it                                                                    | What it should stop, and where that happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Location history | `privacySettings.tunisianCompliance.locationTrackingConsent`; `locationPreferences.shareLocation`   | consent `false`; shareLocation `true` | consent: `PATCH /privacy/settings`, `POST /privacy/consent/*`; no app calls them | Three writers push to `locationPreferences.locationHistory` whatever is saved: `UsersService.updateUserLocation` (`user.service.ts:1369`, `PATCH /users/location`, called by mobile `features/profile/services/userService.ts:245`), `UserLocationService.recordLocationHistory` (`POST /user-locations/history`) and `UsersService.updateLocationPreferences` (`user.service.ts:1314`, `PATCH /users/me/location-preferences`); no app calls the last two. Nothing an app shows reads the history: its readers are `GET /user-locations/current` and `GET /users/me/location-preferences` (no app calls either) and the data export. Each search also stores its coordinates with the user id (`SearchAnalyticsService.recordSearchQuery`). |
| Analytics        | `privacySettings.internationalCompliance.analyticsOptIn`                                            | `false`                               | same endpoints; no app calls them                                                | Every search is stored with the user id (`search/processors/search.processor.ts:69` to `recordSearchQuery`). Read per user by the personalised suggestions (`search-suggestion.service.ts:392`), and without the user by the popular-search aggregates (`search-analytics.service.ts:66`, `:133`). Client analytics on web are already behind the cookie consent banner (`web-performance.md`, "Analytics consent").                                                                                                                                                                                                                                                                                                                         |
| Marketing        | `privacySettings.internationalCompliance.marketingOptIn`; `tunisianCompliance.communicationConsent` | `false`                               | same endpoints; no app calls them                                                | Already stopped by a different, working switch: the notification preferences' marketing channel (`notifications/preferences/send-preference.ts`, `PERSONALIZED_PROMOTION` and `WEEKLY_NEWSLETTER`), which both apps save. Closed 2026-11-22 (notification-preference-gate).                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Only `POST /privacy/data/export` is called by an app (mobile
`features/profile/services/privacyService.ts`). `POST /privacy/consent/withdraw`
with `stopProcessingImmediately` only appends a `RESTRICT_<type>` string
(`privacy-compliance.service.ts:707`) that nothing reads.

## Constraints

- One switch per thing, read in one place by every writer of that thing (CLAUDE
  rule 8): a new history writer must not be able to skip it. A registration
  chain test lists the writers, as `activation-paths.spec.ts` does.
- A saved "off" also deletes what was kept (the location history), and the
  export says the switch's state.
- The apps save it from the existing privacy or location settings, en / fr / ar,
  answered at once (performance.md "Answer at once": a switch, not money).
- Tested over HTTP against a real MongoDB, red on the current code.

## Tasks & Acceptance

Written after the open question is answered.

## Decisions

- 2026-12-07 - Marketing is not built a second time: the notification
  preferences' marketing switch already stops every marketing send, and both
  apps save it. `marketingOptIn` and `communicationConsent` are the duplicate;
  the plan retires them in favour of that switch (export and compliance report
  read the notification preference).

- 2026-12-07, owner answer to the blocking question (in session): live GPS and a
  hand-picked place stay as they are; no GPS movement history is kept, and no
  repeated coordinates in profiles, search logs or analytics; a hand-picked
  place may be kept as one editable preference. Personalised suggestions
  (searches, views, favourites, orders) are a new feature with one switch in
  Privacy settings, off by default until the Tunisian consent requirements are
  verified; turning it off stops collection and deletes the personalisation
  data, never order or payment records; popular searches stay anonymous and
  aggregated, with rare queries hidden; raw events kept 90 days. The owner then
  said not to build anything new in this session: the personalisation feature
  waits for its own session, and no production data is changed without the
  owner's go-ahead.

## Open questions

- Blocking: on or off for someone who never chose. The stored defaults are
  opt-in (`false`: nothing until the user says yes), and no app has ever let
  anyone say yes, so obeying them as stored stops location history and per-user
  search analytics for every account on deploy. The owner's word was "opt-outs"
  (on until the user says no).
  1. Opt-in (recommended; what Tunisian Law 2004-63 and the GDPR expect for
     location history and analytics). Off for everyone until each person turns
     it on; the history kept so far is deleted by a migration. Cost: no app
     shows the location history, so nothing visible changes there; the
     personalised search suggestions stop for everyone who has not turned
     analytics on (the popular searches stay, stored without the user).
  2. Opt-out. On unless saved off; the stored `false` defaults are not read as a
     choice (a saved choice carries its date). Nothing changes for anyone until
     they turn something off.
