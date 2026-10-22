# iOS first build

The first time the iOS app is built, on a Mac. Everything that can be prepared
without one is already in the repository; this page is what is left, in order.
Nothing here has been run yet: walk it once, then record it in the drill log in
[README.md](README.md) and fix this page where it was wrong.

## What is already in the repository

| Piece                                                    | State                                                                                                                                                                                                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FoodWasteApp.xcodeproj/project.pbxproj`                 | The official React Native 0.87.1 template project, plus bundle id `com.toofreshtowaste.app`, `CODE_SIGN_ENTITLEMENTS`, version 1.0.0 (same as Android), iPhone only, and `GoogleService-Info.plist` as a resource. Committed: never regenerate it. |
| `Podfile`                                                | Static frameworks, as `@react-native-firebase` 21 requires                                                                                                                                                                                         |
| `Info.plist`                                             | URL scheme `toofreshtowaste`, camera / photo / location / Face ID texts. The Google Sign-In scheme is a placeholder that `setup-ios.sh` fills in.                                                                                                  |
| `FoodWasteApp.entitlements`                              | Associated Domains (`applinks:toofreshtowaste.com`, `www`) and push                                                                                                                                                                                |
| App icon                                                 | One 1024 x 1024 opaque PNG, the format Xcode 14 and later expect                                                                                                                                                                                   |
| `apps/web/public/.well-known/apple-app-site-association` | Paths match Android's App Links; served as JSON. The Team ID is a placeholder (step 3).                                                                                                                                                            |

`apps/mobile/src/navigation/__tests__/linking.test.ts` fails if the bundle id,
the URL schemes or the Universal Link paths stop agreeing between Android, iOS
and the website.

## You need

- A Mac with the Xcode version React Native 0.87 requires
  ([environment setup](https://reactnative.dev/docs/set-up-your-environment)),
  CocoaPods, Node 24.x and pnpm 10.17.0.
- An Apple Developer account (for the Team ID, signing and push).
- Access to the Firebase project the Android app uses.

## Steps

1. **Firebase iOS app.** Firebase console, Project settings, Add app, iOS,
   bundle id `com.toofreshtowaste.app`. In Authentication, make sure Google is
   an enabled provider: that is what puts `CLIENT_ID` and `REVERSED_CLIENT_ID`
   in the plist. Download `GoogleService-Info.plist` into
   `apps/mobile/ios/FoodWasteApp/`. It is gitignored; never commit it. Without
   it the app crashes at launch (`FirebaseApp.configure()` in
   `AppDelegate.swift`) and Google Sign-In cannot find its client id.
2. **Push.** Apple Developer, Keys, create an APNs key (`.p8`), and upload it in
   Firebase, Project settings, Cloud Messaging, Apple app configuration. The
   backend sends iOS push through FCM, which needs this key.
3. **Team ID in the website file.** Apple Developer, Membership details, Team
   ID. Replace `XXXXXXXXXX` in
   `apps/web/public/.well-known/apple-app-site-association` with it, commit, and
   let Vercel deploy. Check:
   `curl -sI https://toofreshtowaste.com/.well-known/apple-app-site-association`
   shows `200` and `content-type: application/json`. Until then, email links
   open the browser on iOS, not the app.
4. **Setup script.**
   ```bash
   pnpm install --frozen-lockfile
   pnpm build:deps
   bash apps/mobile/ios/setup-ios.sh
   ```
   It checks the plist is for `com.toofreshtowaste.app`, writes its
   `REVERSED_CLIENT_ID` into `Info.plist` (commit that change), creates
   `.xcode.env.local`, and runs `pod install`.
5. **Signing.** `open apps/mobile/ios/FoodWasteApp.xcworkspace`, FoodWasteApp
   target, Signing & Capabilities, choose your Team with automatic signing.
   Associated Domains and Push Notifications come from the entitlements file.
6. **Run.** `pnpm --filter @foodwaste/mobile dev:ios`, then check by hand:
   - the app launches and shows the location chooser, with no permission dialog
     before sign-in;
   - email sign-in, and Google Sign-In returns to the app;
   - `xcrun simctl openurl booted "toofreshtowaste://verify-email?status=success"`
     opens the app on the verify-email screen;
   - the camera and photo prompts (profile photo, order problem report) show the
     texts from `Info.plist`;
   - push, on a real device only (the simulator has no APNs token).
7. **Commit** the `Info.plist` change from step 4 and the Team ID from step 3.
   Not `GoogleService-Info.plist`, `.xcode.env.local` or `Pods/` (all
   gitignored).

## Known gaps

- **Sentry on iOS reports JavaScript errors only.** No Xcode build phase uploads
  iOS source maps or debug symbols yet, so native crashes are unsymbolicated and
  JS stack traces point into the bundle. Add the `@sentry/react-native` Xcode
  phases when iOS releases begin.
- **Permission texts are English only.** Localising them needs
  `InfoPlist.strings` for `fr` and `ar`, registered in the project.
- **No App Store release path yet.** `release:ios` in `apps/mobile/package.json`
  runs `fastlane ios release`, but `apps/mobile/fastlane/Fastfile` has Android
  lanes only.
