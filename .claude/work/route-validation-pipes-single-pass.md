---
status: draft
scope: backend
gate: pnpm --filter @foodwaste/backend check:all
---

## Intent

Proposal, not approved. A request's body and query go through the global
ValidationPipe (`main.ts`, `createAppValidationPipe()`), then again through any
route-level pipe (`@Query(strictValidation())`, `@Body(strictValidation())`,
`@Query(lenientValidation())`). The second pass re-runs every `@Transform` on
its own output; on 2026-11-02 that hid every featured offer from the admin list
(PR #166). Decide, after reading every route that uses one, whether the
route-level pipes stay, and remove them only if nothing depends on them. Open
question 46 in `notification-engine-favourite-back.md`.

## Constraints

- Owner decision 2026-11-02: the current filter checks stay for the release that
  shipped `93b86cce`. Nothing here starts without the owner's approval, and it
  ships as its own PR.
- `test/security/transform-idempotence.spec.ts` and
  `src/admin/__tests__/admin-offer-list.integration.spec.ts` stay whatever is
  decided: they hold transforms to one answer however many passes run.
- Semgrep `nestjs-parameter-validation-pipe-must-be-shared` keeps inline
  `new ValidationPipe(...)` out; a removal updates that rule and the header
  comment of `common/pipes/validation-pipes.ts` together.

## Facts found (2026-11-02, at `93b86cce`)

- 24 `strictValidation()` call sites and 1 `lenientValidation()`
  (`search/search.controller.ts:30`), excluding tests.
- `strictValidation()` has the global pipe's options (`whitelist`,
  `forbidNonWhitelisted`, `transform`) but not its `exceptionFactory`, so the
  global pipe refuses first and the route pipe's own error shape is not reached
  for the same input.
- `lenientValidation()` sets `forbidNonWhitelisted: false`, but the global pipe
  has already refused an unknown parameter with 400, so it loosens nothing.
  Unverified for `/search` by HTTP test.

## Tasks & Acceptance

- [ ] List every route-level pipe with its route, and for each say what the
      second pass changes (expected: nothing). Acceptance: a table in this file.
- [ ] HTTP spec, real MongoDB: `/search` with an unknown query parameter (for
      example `utm_source`). Acceptance: records today's answer (400 or 200)
      before anything changes.
- [ ] Decide with the owner: (a) keep both passes, (b) remove the route-level
      pipes, or (c) keep only `lenientValidation()` routes, made effective by
      exempting them in the global pipe. Acceptance: decision appended below
      with its date.
- [ ] If removing: one PR; each touched route keeps an HTTP spec that sends a
      valid, an unknown and a malformed parameter. Acceptance: full
      `test:db:local` green, specs red when a pipe that still matters is
      removed.

## Decisions

## Open questions

1. Blocking for (c): should public `/search` accept tracking parameters at all?
   It refuses them today if the global pipe runs as read above.
