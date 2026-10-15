---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:unit && pnpm --filter @foodwaste/backend test:db (order-idempotency) &&
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test
---

## Intent

A customer could end up with two orders for one checkout: after a timeout or
lost response (the app re-enables the button and has no way to know the first
request succeeded), or after a failed online payment (the app stays on Checkout,
a second tap creates a second PENDING_PAYMENT order while the first still holds
the stock). Make a retry return the order the first attempt created, without
blocking legitimate customers.

## Audit findings (2026-10-15, read-only review before the change)

- **Rate limit**: `POST /orders` had `@Throttle(1 per 5s)`, enforced only since
  PR #130 (UserThrottlerGuard, keyed per user). The guard runs before the
  ValidationPipe and the handler, so it counts attempts: a sold-out,
  invalid-slot or phone-required refusal spends the slot. Unauthenticated calls
  are rejected earlier by JwtAuthGuard and are not counted.
- **Mobile checkout** (CheckoutScreen -> useCreateOrder -> ordersService): a 2s
  press guard, the button disabled while loading. The phone-number modal places
  the order without the press guard. 2s guard vs 5s throttle: a re-tap between 2
  and 5s got a 429. No idempotency key; no automatic retry (TanStack mutation
  retry does not apply, no axios-retry, offline queue has no order operation);
  the 401 refresh replay is safe (a 401 is returned before an order exists).
  Production timeout 15s. Web has no customer checkout.
- **Duplicate prevention**: none. No key, no "existing order" check; only the
  throttle, which a retry after a 15s timeout is outside of.
- **Inventory**: safe. One `findOneAndUpdate` per offer with
  `$expr: reserved + qty <= total - sold` inside `withTransaction`; concurrent
  writers to the same offer get a WriteConflict and the callback reruns with
  fresh reads, which also protects the slot `maxOrders` pre-check. The k6
  last-bag scenario (`tests/k6/suites/concurrency.js`) asserts it but is not run
  by the GitHub CI; now also covered by a Jest test on a real replica set.

## Tasks & Acceptance

- [x] Backend: optional `Idempotency-Key` header; key + request fingerprint
      stored on the order (`select: false`); partial unique index
      `uniq_customer_idempotency_key` on (customerId, idempotencyKey); a retry
      returns the first order; a concurrent retry loses on the index, rolls back
      its reservation and returns the winner; a reused key with a different
      order is 409 IDEMPOTENCY_KEY_REUSED; a malformed key is 400
      IDEMPOTENCY_KEY_INVALID (en/fr/ar)
- [x] Online replay: an existing PENDING_PAYMENT order gets its payment URL via
      `createRetrySession` (reuses the live attempt), never a second payment
- [x] Throttle: 1 per 5s -> 5 per minute per user (abuse limit, not the
      duplicate guard)
- [x] Mobile: one UUID key per checkout attempt, reused while the order is the
      same, replaced when it changes, after a completed order, or after
      IDEMPOTENCY_KEY_REUSED; an online order keeps its key until paid; a second
      trigger while in flight joins the first request
- [x] Real-MongoDB integration spec (12 cases) incl. the last bag; unit tests
      for key parsing, fingerprint and the hook

## Decisions

- 2026-10-15: **Idempotency-Key header, not a body field or a time-window
  dedupe.** It is the standard shape (IETF draft), backward compatible (old app
  versions send none and behave as before), and exact. Rejected: deduping "same
  customer, same offer, last N seconds" (blocks a legitimate second order and is
  racy without a time-bucket index); keeping 1 per 5s as the duplicate guard (it
  never covered a retry after a 15s timeout and refused honest re-taps).
- 2026-10-15: **The fingerprint is what the order is, not the raw body.** The
  app rebuilds `pickupDate` as "now + 2 minutes" on every tap, so hashing the
  body refused every honest retry (found by the integration test). It covers
  items, shop, slot, pickup day, payment and fulfilment; notes and the time of
  day are left out on both sides (`orderRequestFingerprint`,
  `orderAttemptSignature`).
- 2026-10-15: **A dead order frees its key.** An expired, cancelled or refunded
  order is not replayed: returning it would show the customer a dead order for
  the one they are placing now. The key moves to the new order.
- 2026-10-15: **Key on the order document, no TTL.** UUIDs scoped per customer
  never collide in practice; a separate collection would add a write and a
  cleanup job for nothing.
- 2026-10-15: **Throttle 5 per minute.** Leaves room for a refused attempt and a
  second choice; still caps reservation spam. Tune here if it bites.

## Open questions

- Non-blocking: mobile maps neither 429 nor INSUFFICIENT_STOCK to its own copy
  (it shows the backend's translated message) and does not refetch the offer on
  a stock refusal. Follow-up.
- Non-blocking: run `tests/k6/suites/concurrency.js` in CI or drop its "runs in
  CI" comment.
- Deploy: `db:create-indexes` creates `uniq_customer_idempotency_key` (additive,
  partial: indexes only orders that carry a key, so it is instant on existing
  data).
