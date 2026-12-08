---
status: in-progress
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

- [x] No location history is written: `PATCH /users/location` and
      `PATCH /users/me/location-preferences` replace the one stored place;
      `POST /user-locations/history` is removed (no client called it). Done
      2026-12-07, `users/__tests__/no-location-history.integration.spec.ts` (10
      cases, real MongoDB, 9 red on the old code).
- [x] An old trail is never read as the current place:
      `GET     /user-locations/current` and `GET /users/me/location-preferences`
      read only the stored place (`lastKnownLocation`, the trail's oldest entry,
      removed from the reply; no client read it).
- [ ] Delete the stored history: waits for the owner (Open questions).
- [ ] Personalised suggestions: a later session (Decisions, owner answer).
- [ ] Analytics opt-out: a later session, with personalisation.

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

- 2026-12-07 - Location history stopped in the code only. The single stored
  place is kept, from GPS or by hand, as before (the owner's "live GPS and a
  hand-picked place stay as they are"): it is one value, replaced, not a trail.
  `USER_LOCATION_HISTORY_MAX` is gone with its last writer. The stored history
  is left as it is; the read and clear endpoints stay so its owner can see and
  remove it.

## Open questions

- Answered (owner, 2026-12-07, Decisions): no location history at all; the
  opt-in / opt-out question no longer applies to location.
- Blocking, owner: delete the history stored before 2026-12-07 (a migration that
  `$unset`s `locationPreferences.locationHistory`). Not run: production data
  changes only on the owner's go-ahead. Until then it stays readable in the
  export and clearable by its owner, and nothing reads it as a current place.
- Later session: personalised suggestions (switch off by default, anonymous
  popular searches, 90-day raw events), per the owner's answer.
