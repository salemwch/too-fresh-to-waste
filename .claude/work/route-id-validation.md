---
status: in-review
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:unit && test:db && scripts/ci/sast.sh (Semgrep gate)
---

## Intent

A malformed id must answer 400 `INVALID_ID` in the caller's language, never 500.
The 2026-10-17 k6 run hit `GET /orders/merchant-revenue-chart` (a removed route
that fell through to `GET /orders/:id`), which reached
`new Types.ObjectId('merchant-revenue-chart')` and answered 500. No route
validated its ids. Same session: enforce `FEATURE_ONLINE_PAYMENT` on the server,
and move the auto-feature schedule into the cron slot table.

## Constraints

- Every user-facing error goes through the en/fr/ar catalog (`appError`).
- Services keep their `id: string` signatures (no blast radius into services).
- Payments already in flight must still settle whatever the flag says.

## Tasks & Acceptance

- [x] `@ObjectIdParam` / `@ObjectIdQuery` (`common/pipes/object-id.pipe.ts`):
      strict 24-hex check, `INVALID_ID`; optional query ids pass when absent or
      empty. 158 route params and 18 query params converted.
- [x] Safety net in `AllExceptionsFilter`: Mongoose ObjectId `CastError` and the
      driver's invalid-hex `BSONError` become 400 `INVALID_ID`; any other BSON
      error stays 500. `object-id-http.spec.ts` (15 cases, real HTTP, fr/ar).
- [x] Semgrep `wfa-route-id-must-be-validated` in the CI gate, with fixtures.
      Four exemptions, each saying what the id is: `templateId` (template key),
      `sessionId` (uuid v4), `placeId` x2 (Google).
- [x] The two never-implemented inventory routes answer 501 `NOT_IMPLEMENTED`
      instead of throwing a bare Error (500).
- [x] `FEATURE_ONLINE_PAYMENT` enforced at order creation (before stock is
      reserved) and at both Konnect entry points; `ONLINE_PAYMENT_UNAVAILABLE`
      in en/fr/ar. Load-test compose and `seed:loadtest` set the flag.
- [x] Reconciliation's payment-attempt query gets `{ status, createdAt }`;
      explain() proves IXSCAN (COLLSCAN without it).
- [x] Auto-feature: every 5 minutes in its own slot (`55 1-59/5 * * * *`).
- [ ] Owner, Render dashboard: delete `AUTO_FEATURE_CRON_SCHEDULE` and
      `MONGO_MIN_POOL_SIZE` (keep `MONGO_MAX_POOL_SIZE=20`).

## Decisions

- 2026-10-18: own pipe, not @nestjs/mongoose's `IsObjectIdPipe`: that one uses
  `Types.ObjectId.isValid`, which accepts any 12-character string, and answers
  in English with the raw input echoed, outside the error catalog.
- 2026-10-18: both layers. The decorator is the contract (explicit, checked by
  Semgrep); the filter is the net for every other way a bad id arrives (body, an
  old route). Rejected: filter only (hides which routes take ids) and pipe only
  (one missed route is a 500 again).
- 2026-10-18: Semgrep, not a Jest source scan, enforces adoption: the repo's
  pipe rules already live there and gate CI. The first pattern tried
  (`@Param($N) $X`) matched nothing in Semgrep 1.180; the method-shaped one with
  `focus-metavariable` does, proven on fixtures and on a full scan (619 files,
  exactly the four exemptions before they were annotated).
- 2026-10-18: payment crons stay on. Expiry releases stock of unpaid online
  orders and reconciliation settles payments whose webhook never arrived (and is
  the Sentry scheduler heartbeat). Idle, each run is one lock and one indexed
  query. The real gap was the server accepting `online` while the flag was off.
- 2026-10-18: the inventory stubs answer 501 rather than being removed: removing
  routes changes the committed OpenAPI spec, a separate step.

## Open questions

- Non-blocking: remove the two inventory stub routes and regenerate the OpenAPI
  types (`packages/shared`, `pnpm generate`).
