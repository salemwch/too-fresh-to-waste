# Subscription module

A merchant pays for an establishment's subscription (tier `standard` or `pro`,
cycle `monthly` or `yearly`) through Konnect. This module starts the payment,
confirms it from Konnect's webhook, and sets the establishment's subscription
fields. It also owns the payment client the rest of the backend uses
(`KonnectService`, exported, with the stub swap-in for tests).

The trial and the daily expiry scan live elsewhere
(`admin/tasks/trial-expiry.task.ts`); this module's `subscription-period.ts`
computes the expiry the scan reads.

## Routes

Controller `subscriptions` (`subscription.controller.ts`).

| Route                                | Guard / role                                   | Service                                     | Notes                                                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET subscriptions/status`           | `JwtAuthGuard`, `MERCHANT`, `LOCATION_MANAGER` | `SubscriptionService.getStatusFor`          | optional `establishmentId`; `canPublishOffers` is false only when `suspended`; a location manager reads their assigned point only (403 otherwise)                                                                                               |
| `POST subscriptions/initiate`        | `JwtAuthGuard`, `MERCHANT`                     | `SubscriptionService.initiatePayment`       | body `tier`, `cycle`, optional `establishmentId`; 400 `SUBSCRIPTION_RENEW_TOO_EARLY` when more than 7 days remain; 404 `MERCHANT_NOT_FOUND`                                                                                                     |
| `POST subscriptions/webhook/konnect` | none (no guard)                                | `SubscriptionService.handleWebhook`         | always answers `{ received: true }`; see Rules                                                                                                                                                                                                  |
| `GET subscriptions/verify`           | `JwtAuthGuard`, `MERCHANT`                     | `SubscriptionService.handlePaymentCallback` | `paymentRef` query (`VerifyPaymentQueryDto`: letters, digits, `-`, `_`, 1-64; else 400 before Konnect is asked); `{ success, establishmentId? }`, read only: `success` is Konnect's "completed", `establishmentId` only when the caller owns it |

The establishment lookup (`findMerchantEstablishment`) matches on `ownerId`, so
a merchant only reaches their own establishments.

## Data

No schema of its own. It writes the `Establishment` document:
`subscriptionStatus`, `subscriptionTier`, `subscriptionCycle`,
`subscriptionExpiresAt`, `isActive`, and the in-flight `pendingTier`,
`pendingCycle` and `lastPaymentRef`. `User` is read for the payer's name and
email.

## Jobs and events

No cron or queue here. On a confirmed payment the service emits
`establishment.subscription.activated` through `EventBusService` (payload:
`establishmentId`, `establishmentName`, `ownerId`, `tier`, `cycle`,
`subscriptionExpiresAt`, `paymentRef`). Both writers also drop the
establishment's detail cache key so the owner's read is fresh at once.

## Rules

- **Prices** (`@foodwaste/shared`, `subscription-pricing.ts`, owner grid of
  2026-11-05): standard 19.900 TND HT a month or 238.000 a year, pro 29.900 or
  358.000, TVA 19% added, the total rounded to the nearest 100 millimes, half up
  (owner, 2026-12-06). Konnect is asked for the TTC (`ttcMillimes`: 23,700 /
  283,200 / 35,600 / 426,000 millimes). The merchant dashboard's plan dialog
  reads the same table, so the price shown is the price charged.
- **Webhook** (`handleWebhook`): does not trust the body. It takes only
  `payment_ref`, re-reads the payment from Konnect (`getPaymentDetails`), and
  acts only on status `completed` for an establishment whose `lastPaymentRef`
  matches. Anything else is logged and ignored, never an error to the caller.
- **Amount check**: the captured amount must equal the amount the payment was
  started for, `pendingAmountMillimes`, written at initiate with the pending
  tier and cycle, so a price change cannot refuse a payment already under way. A
  pending payment started before that field existed is checked against the
  table. On a mismatch nothing is granted and the pending fields stay for
  reconciliation; on a grant all three are cleared.
- **Duplicate delivery**: a webhook for an establishment already `paid` with
  more than 7 days left is skipped.
- **Expiry** (`subscription-period.ts`, `nextSubscriptionExpiry`): a month is 30
  days, a year 365 (`SUBSCRIPTION_CYCLE_DAYS`, the lengths the per-day price is
  shown over). Renewing early extends from the current expiry; a lapsed or trial
  subscription restarts from now. The same function serves the admin
  mark-as-paid path so the two cannot drift.
- **Renewal window**: a `paid` establishment can start a new payment only within
  7 days of expiry.
- **Provider choice** (`payment-provider.factory.ts`): Konnect by default;
  `PAYMENT_PROVIDER=stub` selects `StubPaymentService`, and the factory throws
  `InsecurePaymentProviderError` at bootstrap when that is set with
  `NODE_ENV=production`.

## Configuration

Names only, read through `ConfigService`:

- `PAYMENT_PROVIDER` (default `konnect`), `NODE_ENV`
- `KONNECT_API_KEY`, `KONNECT_WALLET_ID` (default empty), `KONNECT_API_URL`
  (default the Konnect preprod URL)
- `KONNECT_SUBSCRIPTION_SUCCESS_URL`, `KONNECT_SUBSCRIPTION_FAIL_URL` (defaults
  on `http://localhost:3001/merchant/subscription/...`)
- `KONNECT_WEBHOOK_URL` (default
  `http://localhost:3000/api/v1/subscriptions/webhook/konnect`)

## Tests

- `__tests__/subscription-period.spec.ts`
- `__tests__/webhook-amount-verification.spec.ts`
- `__tests__/subscription-price.integration.spec.ts` (HTTP, real MongoDB:
  initiate then webhook, every tier and cycle)
- `packages/shared/src/utils/__tests__/subscription-pricing.spec.ts` (the grid)
- `services/konnect-millimes.spec.ts`
- Related: `admin/__tests__/establishment-status-cache.integration.spec.ts`
  (real MongoDB)
