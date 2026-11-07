# Android release

Ship a new build of the app to Google Play. Package `com.toofreshtowaste.app`,
production flavor, signed Android App Bundle (AAB).

The release is **staged**: every build goes to the internal track first, is
promoted to beta (open testing), then to production at 10%, and the rollout is
raised by hand in the Play Console.

## Before you start

| You need                               | Where it lives                                                             |
| -------------------------------------- | -------------------------------------------------------------------------- |
| The upload keystore and its passwords  | Password manager. Never in the repository                                  |
| `apps/mobile/.env.production`          | Local only, gitignored. Release fails on any `REPLACE_WITH...` placeholder |
| The next `versionCode`                 | Play Console > App bundle explorer: **one more than the highest** listed   |
| The `versionName`                      | `"version"` in `apps/mobile/package.json`. Raise it in the release commit  |
| A Play service-account JSON (Fastlane) | Password manager. Passed as `GOOGLE_PLAY_JSON_KEY`                         |

**`versionCode` is required.** A production release without a valid
`VERSION_CODE` (1 to 2100000000, Play's limit) stops at
`preProductionReleaseBuild` and points here. `-PVERSION_CODE` wins over the
environment variable. It used to default to 1, which Google Play rejects only
after the upload. Play refuses any code that is not higher than every earlier
upload, on every track, including deleted drafts.

The Sentry release of a build is
`com.toofreshtowaste.app@<versionName>+<versionCode>` (the SDK's default), so a
reused code would also merge two builds' crashes.

## Release numbering

Every release has two numbers. The installed app reports both, read from the
package itself (`AppBuildModule`), on every request (`X-App-Version`,
`X-App-Build`).

| Number        | Rule                                                                                                                                                            | Used for                                                                                  |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `versionCode` | One more than the highest code ever uploaded, on any track. Never reused, never lowered                                                                         | Play's ordering, in-app updates, and the API's minimum build (`MIN_ANDROID_VERSION_CODE`) |
| `versionName` | `major.minor.patch`, raised in every release commit: patch for fixes only, minor for a new feature, major for a change users must relearn. Never the same twice | What users and Sentry see                                                                 |

Only the `versionCode` decides anything. The server never compares names: until
2026-11-07 every build reported the name "1.0.0".

## 1. Verify the commit

From the repository root, on the commit you will ship:

```bash
pnpm --filter @foodwaste/mobile type-check
pnpm --filter @foodwaste/mobile test
pnpm --filter @foodwaste/mobile check:release-bundle
```

`check:release-bundle` builds the release JS bundle with Metro, as Gradle's
`createBundle*ReleaseJsAndAssets` does, in about a minute. Jest cannot stand in
for it: it loads a package's CommonJS build, Metro its ESM one. zod 4's
`export * as core` passed every test and failed `bundleProductionRelease`
(2026-10-27).

Then the first-run gate on a device with the build you intend to ship
(`.claude/rules/testing.md`, "First run is its own test surface"):

```bash
pnpm --filter @foodwaste/mobile check:fresh-install
```

## 2a. Build and upload with Fastlane (preferred)

Fastlane builds the production flavor only and uploads it to the internal track
as a draft.

```bash
cd apps/mobile
export KEYSTORE_PATH=/absolute/path/to/upload.keystore
export KEYSTORE_PASSWORD=... KEY_ALIAS=... KEY_PASSWORD=...
export GOOGLE_PLAY_JSON_KEY="$(cat /absolute/path/to/play-service-account.json)"
export VERSION_CODE=<next code>
# VERSION_NAME is optional; it defaults to package.json
bundle exec fastlane android internal
```

Set the variables in a shell you close afterwards, not in a file in the
repository. Fastlane hides the Gradle command so the passwords stay out of the
log.

## 2b. Build by hand and upload in the Play Console

```bash
cd apps/mobile/android
# keystore.properties (copied from keystore.properties.example, gitignored)
# or the KEYSTORE_* variables above provide the signing key
VERSION_CODE=<next code> ./gradlew bundleProductionRelease
```

The bundle is at
`app/build/outputs/bundle/productionRelease/app-production-release.aab`. Upload
it to **Internal testing** in the Play Console.

`pnpm --filter @foodwaste/mobile build:android:bundle` runs the same task. Do
not use `./gradlew bundleRelease`: it builds the dev and staging flavors too.

## 3. Promote

Install from the internal track on a real device and walk sign-in, an order and
a deep link (password reset). Then:

```bash
bundle exec fastlane android beta         # internal -> beta (open testing)
bundle exec fastlane android production   # beta -> production at 10%
```

Raise the rollout in the Play Console (10% -> 50% -> 100%) while the crash-free
rate in Sentry holds for that release. To stop a bad rollout, **halt** it in the
Play Console; a halted release can be fixed only by a new, higher `versionCode`
([rollback.md](rollback.md) covers the API side).

## Making an update mandatory

An Android build below `MIN_ANDROID_VERSION_CODE` is refused (426
`APP_UPDATE_REQUIRED`) on the routes that carry `AppVersionGuard`: sign-in,
Google sign-in, session refresh, `/auth/me`, placing an order, and the pickup
and delivery handover steps. A refused session cannot refresh, so the build
stops working within one access-token lifetime. The app shows its blocking
update screen on the first refusal: Google Play's own update, or the Store page
where Play cannot run it.

1. Wait until the build that must be the minimum is at **100%** on the
   production track. Below that, some users would be told to update to a build
   Play does not offer them yet, and would be locked out.
2. In Render, set `MIN_ANDROID_VERSION_CODE` to that build's `versionCode` and
   let the API restart. `GET /api/v1/config/app-version` then answers it as
   `minVersionCode`.
3. Builds from before 2026-11-07 send no build number and count as 0, so any
   minimum stops them too, through the update screen they already have.
4. To lift it, set the variable to `0` (or remove it).

An optional update needs nothing: Play tells the app a newer build exists, and
the app offers to download it in the background.

Test an update flow on a device through internal app sharing: install the lower
build from its sharing link, upload a higher `versionCode`, open that link but
do not install from the Play page, then open the app
(https://developer.android.com/guide/playcore/in-app-updates/test). The account
must own the app (installed from Play at least once).

## After the release

- Tag the commit `mobile-v<versionName>+<versionCode>` so the shipped source can
  be found again.
- Add a row to the drill log in [README.md](README.md) the first time this page
  is used, with anything that did not match it.
