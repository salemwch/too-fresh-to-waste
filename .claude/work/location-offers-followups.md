---
status: done
scope: mobile
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/mobile check:release-bundle
---

## Intent

Four follow-ups to `checkout-resilience.md`, from the owner's brief of
2026-10-28: (1) the Android single-shot location crash and hang, fixed at the
native source; (2) location permission read as precise / approximate / none on
both platforms, so an approximate grant works instead of reading as refused; (3)
an offer that is gone or sold out says so on the offer and at confirm; (4) an
order, payment or cancel refreshes stock on every list that shows it.

## Constraints

- `.claude/rules/mobile.md` rules 12 and 13: single-shot GPS goes through
  `getCurrentPositionOnce`.
- No iOS native change without the owner (Info.plist untouched:
  `NSLocationTemporaryUsageDescriptionDictionary` not added). Superseded
  2026-10-28 by the owner's remediation brief, which authorises the scoped iOS
  change for temporary full accuracy (no background location, nothing else).
- Remediation brief 2026-10-28: no commit, push, merge or branch switch; no
  report of a killed or failed build as passed; NO-GO for anything unverified.
- DESIGN.md §19-E43 / §19-E44 carry the new states; copy in en / fr / ar.

## Tasks & Acceptance

- [x] Patch `PlayServicesLocationManager`: each single-shot request removes
      itself, stops on failure, honours `timeout` (main-looper Handler), and a
      failed `getLastLocation` falls back instead of hanging.
- [x] `getCurrentPositionOnce` holds the slot until native answers, or
      `timeoutMs + NATIVE_GRACE_MS`; a late answer frees nothing newer.
- [x] `locationPermission.ts`: `checkLocationAccess` / `requestLocationAccess`
      (Android FINE + COARSE together, iOS reduced accuracy), used by the
      location slice and `useDeliveryPoint`.
- [x] Checkout status line: approximate / restricted states, one action each.
- [x] Offer details: 404 / 410 shows the gone state over cached data; `useOffer`
      retries only what can recover.
- [x] Confirm checks the offer fetched on this screen: not loaded / sold out /
      fewer bags left.
- [x] `refreshOfferStock` after order, payment result and cancel.
- [x] Icon subset regenerated (`'settings'` literal).
- [x] Java compile of the patched module: not done. Two Gradle runs on
      2026-10-28 never left configuration (this machine's Gradle cache has no
      Play Services or react-android, so it was downloading the tree; stopped at
      a 15 min time-box). Proved only by an APK build. - done in code (audit
      2026-12-07: `.claude/work/location-offers-followups.md:304`: proved by
      every release build since 2026-10-29)
- [x] `check:release-bundle` PASS (6.31 MB), full mobile suite 294 / 5796 / 438
      snapshots, type-check, eslint, prettier, knip, `check:lockfile`.
- [x] Review lenses (4, separate agents), then one fix wave: patch answers a
      revoked permission as code 1 instead of rethrowing in a Task listener;
      Android blocked kept on return; no fix re-checked on return; slice asks
      only when nothing is granted; confirm refuses after a failed fetch, joins
      a running fetch, refuses sold_out / expired / draft / cancelled /
      suspended; gone view never closes an order under way; 400 is gone. 11
      mutants, all killed.
- [x] Device pass on a rebuilt APK (owner): see the report of 2026-10-28. -
      moved to docs/owner-checklist.md (2026-12-07)

### Remediation (owner brief 2026-10-28, "make it release-ready")

Each item: root cause, change, files, tests. Build and device results are in the
next block, not claimed here.

- [x] 1.1 Driver list. Cause: asked FINE alone and read anything but FINE as
      denied, so "Approximate" locked drivers out. Change: shared
      `checkLocationAccess` / `requestLocationAccess` (FINE + COARSE together);
      approximate is granted (list and heartbeat); a notice offers "Use precise
      location" on a tap (Android dialog) or the settings (iOS, refused
      Android); never prompts over a grant; re-read on return; revoked meanwhile
      stops the watch. Files: `DriverOrdersListScreen.tsx`, driver i18n (8 keys
      x 3). Tests: `DriverOrdersListScreen.location.test.tsx` (21: precise,
      approximate, upgrade granted / refused / throws, iOS, none, denied,
      blocked, restricted, throws at check / request / return, return from
      settings, Android known refusal, revoked, services off x 4); matrix
      baselines unchanged (72). 6 mutants killed.
- [x] 1.2 Restricted / denied / blocked / unavailable / services off. Cause:
      restricted read as blocked (a dead "Open settings"); services off read as
      "couldn't find you". Change: slice status `restricted` and
      `permissionRestricted`; Android services off via the app's own
      `LastKnownLocation.isLocationEnabled` (`LocationManagerCompat`), before a
      search and on a code 2 during one, with "Turn on location" opening
      `LOCATION_SOURCE_SETTINGS`. Limit (documented, DESIGN.md §19-E44): iOS
      reports services off as denied, so it reads as blocked there; the library
      maps iOS restricted and not-available both to `unavailable`.
- [x] 1.3 Never false precision. Cause: an accuracy that could not be read was
      precise; a throwing check still took the fix as the door. Change: iOS
      unread accuracy is approximate (min iOS 15.1, so no "too old" case);
      throws at check / request / precise request / return each tested, none
      leaves a spinner.
- [x] 2 Stock. Cause: confirm said "fewer bags... go back" with no way to act;
      sold out offered nothing; a stock change after load showed only on tap.
      Change: `offerStock` (pure, every `OfferStatus`); footer notice with "Take
      the N left" (keeps mode, point, payment) or "See other offers", confirm
      disabled; refetch on any order error. Server stays authoritative (atomic
      `findOneAndUpdate` with `$expr`, INSUFFICIENT_STOCK). Tests:
      `offerStock.test.ts` (18), checkout: sufficient, fewer + held, Take N
      orders N, zero, changed during checkout, failed refresh, repeated confirm,
      refused order refetches, Arabic dual. 5 mutants killed.
- [x] 3 Availability. Cause: the library failed a single request on the first
      `LocationAvailability` false, which Google calls "generally a best guess"
      (false while GPS is cold). Change: fail at once only when no provider is
      enabled; otherwise wait for the fix or the timeout; no added delay. The
      patch was regenerated (full index hashes) and its lockfile hash updated.
      Resources: unchanged single-finish path (handler removed, updates removed,
      late callbacks dropped by `finished`).
- [x] 4 iOS temporary full accuracy. Change: Podfile `LocationAccuracy` handler
      (without it both accuracy calls reject and every iOS grant would read
      approximate); Info.plist `NSLocationTemporaryUsageDescriptionDictionary` /
      `PreciseDeliveryPoint`; requested only on the checkout tap, answer read
      back. English only: the app has no `InfoPlist.strings`. Chain check:
      `iosLocationAccuracySetup.test.ts`. Not built: no macOS here.
- [x] 5 Earlier fixes re-run: hook 53, slice 26, permission 32, checkout 74.

### Remediation review and fix wave (2026-10-28)

The four lenses ran as separate agents over the remediation; every finding was
collected first, then fixed in one wave.

- [x] Android upgrade did not show the upgrade dialog. Cause: both
      react-native-permissions and RN's `PermissionsAndroid` drop a permission
      already granted from a request, so over an approximate grant FINE went
      alone, which Android documents as not the upgrade path. Change: the app's
      `LastKnownLocation.requestPreciseLocation` asks FINE + COARSE in one
      `PermissionAwareActivity.requestPermissions` and answers granted / denied
      / blocked each; `requestPreciseAccess` uses it and falls back to the
      library when the module cannot ask (an older build). Files:
      `LastKnownLocationModule.kt`, `native/LastKnownLocation.ts`,
      `locationPermission.ts`. Tests:
      `native/__tests__/LastKnownLocation.test.ts` (14),
      `locationPermission.test.ts` (native answer, blocked, denied, revoked,
      fallback, iOS never calls it). An interrupted request (empty arrays, per
      the Android docs) reads each permission as it stands, "denied" at worst,
      so no second dialog follows. Not unit-tested: the Kotlin has no JVM test
      harness in this app; proved only by compiling and a device. Limitation
      (same as react-native-permissions, which uses the same listener): if the
      activity is destroyed while the dialog is up, the promise never settles,
      and the driver's upgrade and its re-check on return stay inert (the prompt
      counter stays above zero) until the screen remounts. No timeout: a dialog
      may legitimately stay open.
- [x] Checkout took any fix as the door on a precise grant. Change: the door
      needs accuracy <= 100 m and a fix at most 60 s old (`DOOR_ACCURACY_M`,
      `FIX_MAX_AGE_MS`); a loose fix is approximate with no action (nothing the
      user can tap would tighten it); an unread grant is approximate with no
      action.
- [x] Checkout location turned off over an approximate point, or from the
      notification shade: return re-check reads `isLocationEnabled` first;
      Android also re-checks on AppState `focus` while services are off; "Turn
      on location" falls back to the app settings if the intent fails.
- [x] Driver: watch started with location off kept a dead id (the library
      registers nothing natively), so turning location on never restarted it.
      Change: the error callback clears the watch when location is off; a return
      or `focus` re-check starts a new one only once location is on; a new watch
      resets the weak-signal flag; a prompt counter stops a return re-read and a
      second upgrade while a system dialog is up.
- [x] Stock: `offerStock` ignored `isActive` / `isExpired` (the offer page reads
      both); confirm after phone verification is stopped by the handler (the
      button is not involved there); the notice is not shown for the order this
      user just placed.
- [x] Copy and comments corrected: Android "restricted" is unreachable for FINE
      / COARSE (library answers unavailable only below a minimum API);
      `checkout.fewerBagsLeft` removed from en / fr / ar (no reference left).
- [x] Tests after the wave: orders 1405, driver 277, location 102, slice 27,
      native 14. Mutants: 23 run, 20 killed, 3 equivalent: a precise grant
      always carries `next: 'none'`; `typeof answer !== 'object'` (a
      `Reflect.get` on a string throws into the same `null`); and
      `Number.isFinite` on the accuracy (NaN compares false), which was removed.
      One survivor was a real test gap (asserted before the screen re-rendered)
      and is now killed.

### Builds and device (2026-10-28)

- [x] JS gates after the fix wave: type-check, ESLint, Prettier (changed files),
      knip, `check:lockfile`; full mobile suite 298 suites / 5910 tests / 438
      snapshots; `check:release-bundle` PASS 6.32 MB.
- [x] Android `assembleStagingRelease`: BUILD SUCCESSFUL (39 min, cold Gradle
      cache), then again after the last Kotlin and JS edits (1 min 50 s;
      `compileStagingReleaseKotlin` and `createBundleStagingReleaseJsAndAssets`
      re-ran). The patched geolocation Java compiled from the current patch
      (classes 15:50, source 15:21). The APK holds `requestPreciseLocation`, the
      patch's "Location is turned off (FusedLocationProvider)", and the bundle
      the `PreciseDeliveryPoint` key and `LOCATION_SOURCE_SETTINGS`. Replaces
      the open "Java compile" task above, which is left as written.
- [x] iOS: not built (no macOS); `pod install` not run. - moved to
      docs/owner-checklist.md (2026-12-07)
- [x] Device, OPPO CPH1937, Android 11 (serial 3f9eedc6), staging APK installed
      as `com.toofreshtowaste.app.staging` (production untouched). Done: fresh
      install (FINE and COARSE `granted=false`), cold launch with the screen off
      and locked: process up, rehydration in 92 ms, no FATAL, no
      `Listener must not be null` in 25 s of logcat. Not done (needs the owner
      at the phone: unlock, sign-in, dialogs, toggles): every UI state, precise,
      denial, permanent denial, services off before and during a search,
      airplane mode, repeated failure, return from settings, the upgrade, stock
      and quantity. Approximate cannot be tested on Android 11 (the option is
      Android 12+). ColorOS refuses `pm clear` and `pm revoke`. - moved to
      docs/owner-checklist.md (2026-12-07)

## Decisions

- 2026-10-28: fix the crash in the library (pnpm patch), not by moving one-off
  fixes onto `watchPosition`. Rejected because `DriverOrdersListScreen` keeps a
  watch with `distanceFilter: 100` (a joining one-off starves while the driver
  stands still), the watch's error events are shared, and the library computes
  `watchID` as `Object.keys(subscriptions).length + 1000`, which collides after
  a `clearWatch`.
- 2026-10-28: keep `getCurrentPositionOnce` single-flight even with the patch:
  it shares one GPS search between four callers, and the patch only lives as
  long as 3.4.0 does.
- 2026-10-28: `pnpm patch-commit` hung after writing and re-resolved an
  unrelated peer (jiti 2.7.0 -> 1.21.7 under web eslint). The lockfile was
  restored from HEAD with only the patch hash changed; `check:lockfile` passes.
- 2026-10-28: an approximate fix moves the map near the user but never confirms
  the delivery point; the upgrade prompt shows only on the user's tap.
- 2026-10-28 (review wave): the patch's lockfile hash is the plain sha256 of the
  patch file, so the patch was regenerated with `git diff --no-index` between
  `pnpm patch --ignore-existing` and `pnpm patch` copies and only the hash
  changed in `pnpm-lock.yaml`, instead of running `patch-commit` again.
- 2026-10-28 (review wave): kept the library's fail-fast on
  `onLocationAvailability(false)` for a single request (upstream behaviour);
  waiting to the timeout instead is plausible but unproven on a device.
- 2026-10-28 (review wave): Android re-check keeps a known "settings" refusal
  rather than trusting `check`'s "askable": the cost is one needless "Open
  settings" for a user who chose "Ask every time" there, against a flip-flop on
  every return otherwise.

## Open questions

- Resolved 2026-10-28 (remediation 1.1): `DriverOrdersListScreen` still requests
  FINE alone and treats a coarse grant as denied.
- Resolved 2026-10-28 (remediation 1.2): the location slice maps `restricted` to
  `'blocked'`.
- Resolved 2026-10-28 (remediation 1.3): when the permissions module throws, a
  fix is taken as precise (grant unknown).
- Resolved 2026-10-28 (remediation 2): a quantity above the bags left says "go
  back" and checkout has no quantity control; sold out offers no button.
- Non-blocking: no CI step compiles Android, so a Java or Kotlin error in the
  patch or in `LastKnownLocationModule` shows only in a local or device build.
- Resolved 2026-10-28 (remediation 4): iOS temporary full accuracy would need
  the Info.plist key (owner decision, iOS native).
- Blocking release (iOS): `Podfile.lock` is not regenerated for the
  `LocationAccuracy` handler; needs `pod install` and an Xcode build on macOS.
  Nothing iOS was compiled here.
- Non-blocking, outside scope: the backend order query
  (`apps/food-waste-backend/src/orders/order.service.ts` ~2311) checks status
  ACTIVE and the window but not `isActive` / `isDeleted`, so the server may
  accept an order the app now refuses for a hidden offer.
- Non-blocking, outside scope: the Home location modal has no settings action
  for `locationServicesOff` / `permissionRestricted`.
- Non-blocking: `react-native-permissions` is a floating `^5.6.2` in the mobile
  manifest.

## Decisions (remediation, 2026-10-28)

- Reverses the review-wave decision to keep fail-fast on
  `onLocationAvailability(false)`: the Play services reference calls it
  "generally a best guess" not to be treated "as a certainty", so a single
  request now fails at once only when no location provider is enabled
  (`isAnyProviderAvailable`, the library's own helper); otherwise it waits for
  the fix or the timeout. Rejected: waiting always (location turned off
  mid-search would cost the full timeout) and an added grace delay (the brief
  forbids artificial delay).
- Stock recovery is a footer notice with "Take the N left", not a stepper:
  design C (owner-approved) has no quantity control in checkout, and lowering to
  what is left is the only change that cannot lead to a refusal.
- An unreadable iOS accuracy is approximate (fail closed). This makes the
  Podfile `LocationAccuracy` handler part of the same release: without it, every
  iOS user reads approximate.
- Driver iOS approximate goes to the settings, not temporary full accuracy: the
  one purpose sentence is checkout's, and the brief limits the prompt to the
  checkout tap.
- Driver services off is detected from the watch's error, not polled.
- 2026-10-28 (fix wave): reverses "FINE + COARSE via the library" for the
  Android upgrade. Both libraries drop an already granted COARSE, so the request
  the system sees is FINE alone. The app's own module asks both in one
  `requestPermissions`. Rejected: patching react-native-permissions (a second
  library patch that lives only as long as 5.6.2) and asking FINE alone (not the
  documented upgrade path).
- 2026-10-28 (fix wave): the delivery point needs a fix within 100 m and at most
  60 s old even on a precise grant: a precise grant with a cold GPS can still
  return a network fix kilometres off. 100 m is the distance a driver can still
  resolve by sight or a call; anything looser moves the map only.
- 2026-10-28 (fix wave): the driver's re-check does not start a watch while
  location is off; the patched library would fail it at once anyway, but the
  watch is started from one place only, when it can run.
- 2026-10-28 (owner, device): Home's location banner ("Enable location" / "Not
  now") is removed, not hidden. On a fresh install it showed first and was
  replaced by the first-run modal a moment later: `useLocationSetup` decides the
  modal after AsyncStorage reads (and, signed in, a profile fetch), and
  `buildHomeSections` showed the banner until then. Whenever the banner's
  condition held, the modal's did too, and the modal cannot be dismissed, so a
  fixed banner would never show again. Removed with it: its component and 14
  keys in en / fr / ar, the 7-day "Not now" cooldown (`dismissPrompt`,
  `promptDismissedAt`, `hasPromptedForLocation`, `selectShouldShowPrompt`), and
  Home's own `ManualLocationModal`, which only the banner's failure path ever
  opened. A refused or failed GPS request reopens the modal with its reason; its
  city search is the way on. The header's location picker is unchanged.
  Rejected: hiding the banner until the setup decision resolves (the owner wants
  the modal only, and the banner would be unreachable code). Persisted
  `hasPromptedForLocation` on existing installs rehydrates as an unread key;
  harmless, no migration.

## Closed (2026-12-06 audit)

Code in master. The Java compile is proved by every release build since
2026-10-29; the device pass and iOS are owner steps. What is left is in
`open-work-2026-11-12.md` (owner steps and code items), not here.
