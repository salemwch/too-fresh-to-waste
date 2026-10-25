# App config module

Two public endpoints the apps read at start: whether the installed version must
update, and the runtime feature flags. No database, no auth.

## Routes

| Route (public)           | Handler                             | Notes                                                   |
| ------------------------ | ----------------------------------- | ------------------------------------------------------- |
| `GET config/app-version` | `AppConfigController.getAppVersion` | `{ minVersion, latestVersion, updateUrl }`              |
| `GET config/features`    | `AppConfigController.getFeatures`   | `{ onlinePayment }`; clients treat unreachable as "off" |

Read by the mobile `useAppVersionCheck` and `useFeatureFlags` hooks.

## Rules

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

| Variable                 | Default                                             |
| ------------------------ | --------------------------------------------------- |
| `MIN_APP_VERSION`        | `0.0.0`                                             |
| `LATEST_APP_VERSION`     | `0.0.0`                                             |
| `APP_UPDATE_URL`         | the Play Store listing of `com.toofreshtowaste.app` |
| `FEATURE_ONLINE_PAYMENT` | off (anything but `"true"`)                         |

The three version variables are read with their defaults in the controller and
are not declared in `config/env.validation.ts`.

## Tests

- `orders/__tests__/create-order-online-payment-flag.spec.ts`
- `payments/services/konnect-order.service.spec.ts`,
  `payments/__tests__/late-attempt-payment.integration.spec.ts`
