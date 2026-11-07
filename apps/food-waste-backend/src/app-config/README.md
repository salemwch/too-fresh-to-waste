# App config module

Two public endpoints the apps read at start: whether the installed version must
update, and the runtime feature flags. No database, no auth.

## Routes

| Route (public)           | Handler                             | Notes                                                   |
| ------------------------ | ----------------------------------- | ------------------------------------------------------- |
| `GET config/app-version` | `AppConfigController.getAppVersion` | `{ minVersionCode, updateUrl }` + two legacy fields     |
| `GET config/features`    | `AppConfigController.getFeatures`   | `{ onlinePayment }`; clients treat unreachable as "off" |

Read by the mobile `useAppUpdate` and `useFeatureFlags` hooks.

## Rules

- `app-build.ts` is the one reader of the build policy, for this endpoint and
  for `AppVersionGuard`, so the minimum the app is told and the one it is held
  to cannot differ. The unit is the Play `versionCode` (an integer), never the
  version name: until 2026-11-07 every build reported "1.0.0". Builds from
  before then read only `minVersion` / `latestVersion`, which are "1.0.1" while
  a minimum is set (so they show their update screen) and "0.0.0" otherwise.

- `feature-flags.ts` is the one reader of every flag, for this endpoint and for
  the server paths that obey it (`orders/order.service.ts`,
  `payments/services/konnect-order.service.ts`). A flag is read on every call,
  never cached, and only the exact string `"true"` turns it on: a value that
  fails to parse must not enable a payment path.
- `FEATURE_ONLINE_PAYMENT` is enforced by the server, not only the apps: while
  it is off an online order or a payment retry is refused
  (`ONLINE_PAYMENT_UNAVAILABLE`) before stock is reserved
  (`.claude/rules/backend-architecture.md`). A new flag goes in `FeatureFlag`,
  and every server path it gates gets its spec
  (`.claude/rules/registration-chains.md`).

## Configuration

| Variable                   | Default                                             |
| -------------------------- | --------------------------------------------------- |
| `MIN_ANDROID_VERSION_CODE` | `0` (no minimum); validated integer, Play range     |
| `APP_UPDATE_URL`           | the Play Store listing of `com.toofreshtowaste.app` |
| `FEATURE_ONLINE_PAYMENT`   | off (anything but `"true"`)                         |

`APP_UPDATE_URL` is read with its default in the controller.
`MIN_ANDROID_VERSION_CODE` is declared in `config/env.validation.ts`; raise it
only once that build is at 100% on production
(`docs/runbooks/android-release.md`).

## Tests

- `orders/__tests__/create-order-online-payment-flag.spec.ts`
- `payments/services/konnect-order.service.spec.ts`,
  `payments/__tests__/late-attempt-payment.integration.spec.ts`
