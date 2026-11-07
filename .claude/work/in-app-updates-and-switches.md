---
status: in-review
scope: cross-app
gate:
  PR 1 - pnpm --filter @foodwaste/backend check:all && pnpm --filter
  @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile test && pnpm
  --filter @foodwaste/mobile check:release-bundle; PR 2 - the same plus pnpm
  --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test
---

## Intent

Let a shipped Android app be updated and steered from the server, the way large
apps are, without an over-the-air code service: Google Play in-app updates for
new builds, an integer minimum build the server enforces, and server switches
that turn off delivery ordering, Google sign-in, Google sign-up and all public
sign-ups during an incident. Owner pick, 2026-11-07 ("start with Play in-app
updates, then use the feature flags more on mobile"), with the owner's
adjustments of the same day.

## Constraints

- The installed build is the only version source: `versionName` and
  `versionCode` read from the package at run time. Never `.env` `APP_VERSION`,
  never a string comparison for enforcement (owner, 2026-11-07).
- Minimum-version enforcement is the integer `versionCode`
  (`MIN_ANDROID_VERSION_CODE`).
- Builds before this change send only `X-App-Version: 1.0.0` (every `.env` holds
  1.0.0). They must keep working while no minimum is set, and must be stopped
  with an update prompt they can read once one is.
- Play in-app updates: `com.google.android.play:app-update` 2.1.0, our own
  Kotlin module (the app already has five), `startUpdateFlow` (Task result, no
  `onActivityResult`), `isUpdateTypeAllowed` checked before every start, resume
  `DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS` and `DOWNLOADED` on every foreground.
  https://developer.android.com/guide/playcore/in-app-updates/kotlin-java
- Switches: missing or empty = on, `true` = on, `false` = off; any other value =
  off with a warning (a refused boot would keep the old process serving, so the
  feature would stay on during an incident). Read on every call. The backend is
  the source of truth and enforces every switch; clients only hide.
- Sign-in is not Firebase Authentication: Google ID tokens are verified by
  `google-auth-library` in `GoogleAuthService` and accounts live in MongoDB. The
  account-creation boundary is the backend.
- Forgot-password never gives a Google-only account a password
  (`authProvider !== 'local'` sends a "sign in with Google" email). So Google
  sign-in off locks Google-only customers out; Google sign-up is its own switch.
- Delivery off blocks only new delivery orders; every existing order keeps its
  whole lifecycle.
- iOS: no native change (needs explicit confirmation and a macOS runner).

## Tasks & Acceptance

### PR 1 - real build number and Play in-app updates

- [x] Kotlin `AppBuildModule`: `versionName` and `versionCode` from
      `PackageManager` (the installed package), as constants
- [x] `appBuild` (mobile): one reader; one `appVersionHeaders()` sends
      `X-App-Version`, `X-App-Build`, `X-App-OS` from every client that set the
      header itself (apiClient, authService, nearbyOffersService,
      NotificationService x2); `.env` `APP_VERSION` gone
- [x] Backend `MIN_ANDROID_VERSION_CODE` (integer, default 0, validated);
      `AppVersionGuard` compares integers; mobile with neither header = 400 as
      before; `X-App-Version` without `X-App-Build` = a pre-change build = 0;
      `X-App-OS: ios` is not held to the Android minimum
- [x] `GET config/app-version`: `minVersionCode`, `updateUrl`, and for
      pre-change builds `minVersion` = `1.0.1` when a minimum is set (else
      `0.0.0`), `latestVersion` = the same; response DTO + openapi +
      `assertFetchContract`
- [x] Kotlin `InAppUpdateModule` on Play app-update 2.1.0: info, start immediate
      / flexible, complete, install-state events
- [x] `useAppUpdate`: below the minimum = Play immediate, else the blocking
      screen with the Store link; Play update available = the banner, flexible
      download, "Restart to install"; checked at launch and on foreground; a 426
      `APP_UPDATE_REQUIRED` from any request forces the blocking screen
- [x] Copy in en / fr / ar
- [x] Runbook: release numbering rules; raise the minimum only after the build
      is at 100% on production
- [x] Tests: guard over every header shape and boundary (HTTP, real MongoDB);
      config endpoint contract; the update decision over (installed vs minimum)
      x (Play: available + allowed / not allowed / not available / error / in
      progress / downloaded); the 426 interceptor

### PR 2 - server switches

- [x] `FEATURE_DELIVERY_ORDERS`, `FEATURE_GOOGLE_SIGN_IN`,
      `FEATURE_GOOGLE_SIGNUP`, `FEATURE_NEW_SIGNUPS` with the kill-switch reader
- [x] Sign-ups: `POST auth/register`, `POST users`, Google case 3 (unverified
      account taken over) and case 4 (new) refused when sign-ups are off; Google
      cases 3 and 4 also when Google sign-up is off; cases 1-2 stay
- [x] Google sign-in off refuses `POST auth/google`, nothing written
- [x] Delivery off refuses a new delivery order before stock is reserved;
      existing delivery orders keep tracking, cancel, driver steps, support,
      refund, payment retry
- [x] Error codes en / fr / ar; `config/features` reports effective values
- [x] Mobile: hide delivery / Google button / sign-up, last known value or shown
      when the list cannot load; a refusal shows its message, refetches flags,
      falls back to pickup
- [x] Web merchant sign-up: paused state
- [x] A check that lists every user-creation call site and fails on a new public
      one that skips the sign-up switches
- [x] Tests: missing / empty / true / false / invalid for every switch; existing
      Google-only customer; new registrations on all four paths; invitation and
      admin creation with sign-ups off; existing delivery orders

## Decisions

- 2026-11-07: own Kotlin modules over `sp-react-native-in-app-updates` 2.0.0
  (pins react-native-device-info 10.3.0 and underscore 1.12.1, peer
  react-native-siren) and `react-native-in-app-updates` 0.3.2 (one maintainer,
  0.x). Five modules of the same shape already exist.
- 2026-11-07: `startUpdateFlow(info, activity, options)` (Task<Integer>) over
  `startUpdateFlowForResult` with an `ActivityResultLauncher`, which must be
  registered by the activity before it starts; the docs name the Task form for
  hosts that cannot change `onActivityResult`.
- 2026-11-07: Play reports a newer build itself, so `LATEST_APP_VERSION` is no
  longer needed on Android; `MIN_APP_VERSION` and `LATEST_APP_VERSION` are
  retired. Safe: every build reports 1.0.0, so any value above that would
  already have locked everyone out, and none has.
- 2026-11-07: the handover-code protection (#171, "an app from before the
  4-digit code gets the update prompt") never worked, for the same reason. It
  works once `MIN_ANDROID_VERSION_CODE` is set to the first build with the code.
- 2026-11-07: Google case 3 (an unverified email account taken over by the
  Google owner) counts as a sign-up: that account was never active.

- 2026-11-07: a required update whose background download already finished is
  installed (`mandatory` via `install`), not sent to the Store.
- 2026-11-07: the automatic immediate flow runs once per foreground, keyed on a
  foreground count. Keyed on `decision` alone it never re-ran, because the
  decision is the same frozen object across foregrounds; the hook test caught it
  before it shipped.
- 2026-11-07: `RemoteLocationService` (place search) sent no build headers;
  found by the new headers ratchet, fixed.
- 2026-11-07: the guard covers sign-in, Google, refresh, `/auth/me`, order
  creation and the two handover steps, not every route. Enough to stop an old
  build (no refresh, no session); docs say exactly that.

- 2026-11-07: both parts go in one PR (CLAUDE.md, one PR per session), not two.
- 2026-11-07: the switch refusals are 403, not 503 or 400. The app reads 503 as
  "server down" (offline banner, retry every 10 s) and 400 as a bad request; 403
  is shown as the server's message and never signs anyone out. Codes:
  `DELIVERY_UNAVAILABLE`, `GOOGLE_SIGN_IN_UNAVAILABLE`,
  `GOOGLE_SIGNUP_UNAVAILABLE`, `SIGNUPS_PAUSED`, listed once in
  `@foodwaste/shared` `FEATURE_SWITCH_ERROR_CODES`.
- 2026-11-07: `AuthService.register` checks the switch first, before the email
  lookup, so a closed sign-up never says whether an email is taken. `POST users`
  uses a guard, which runs before the multipart upload.
- 2026-11-07: the user-creation check is a source scan
  (`kill-switch-sites.spec.ts`): every creation call is listed as public (with
  its gate) or internal (admin, driver, team, invitation, seed, which must never
  read the switches). Chosen over a runtime registry, which a new call site
  could skip just as easily.
- 2026-11-07: invitation and admin creation are proved by the scan (they never
  read a switch) and by a real-MongoDB write through `UsersService.create` /
  `createLocationManager` with the switches off; the invitation and team
  services themselves are not booted in that spec.
- 2026-11-07: existing delivery orders are proved by the scan (the delivery
  switch is read once, inside `OrdersService.create`, and by the features
  endpoint) rather than by driving tracking, cancel, driver steps and refunds
  with the switch off. Nothing on those paths reads it.
- 2026-11-07: mobile keeps the last switch values on disk
  (`['config', 'features']` added to the persisted keys); the minimum build
  (`['config', 'app-version']`) stays unpersisted. Missing fields from an older
  API read as on. A 403 with a switch code refetches the switches through a
  signal (the 426 pattern), so the screen stops offering the feature.
- 2026-11-07: `auth.service.spec.ts` and `create-order-delivery-address.spec.ts`
  built their service with a config that answered "mock-secret" for every key
  (or had none), which a kill switch reads as off. Their mocks now leave
  `FEATURE_*` unset, as a fresh deploy does.

## Open questions

- Non-blocking: iOS minimum build (`CFBundleVersion`) when iOS ships.
- Non-blocking: `acceptLanguage.ratchet.test.ts` misses typed calls
  (`axios.get<T>(`); the headers ratchet matches them. Widening it is its own
  change (its files would need checking).
- Owner, PR 1: the update flows need a device pass from the Play internal track
  (runbook, "Making an update mandatory").
- Next topic (owner, 2026-11-07, after both PRs merge): a merchant API key so a
  POS system reports remaining stock, and offers or surprise bags are created
  from it.
