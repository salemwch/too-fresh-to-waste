---
status: draft
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local
---

## Intent

Move the backend from Mongoose 8 (MongoDB driver 6.x) to Mongoose 9 (driver
`~7.9`), so the driver carries the fix for GHSA-qmhq-mh7j-xr7c (SRV redirect,
critical, fixed in 7.8.0) instead of the boot guard that refuses
`mongodb+srv://` today. Then remove the guard, its `ignoreGhsas` entry and the
seed-list requirement together.

## Constraints

- Cross-major: `.claude/rules/dependencies.md` "Cross-major is the dangerous
  case". Prove every changed path by running it (real-MongoDB suites), not by a
  green type-check.
- Mongoose 9's migration guide is read first and every breaking change in it is
  checked against the code (not verified yet: listed from memory only, to
  confirm against the guide, for example pre middleware that calls `next()`).
- `@nestjs/mongoose` and `@nestjs/terminus` must support Mongoose 9 at the
  versions chosen (check their peer ranges with `npm view`).
- Production keeps the `mongodb://` seed list until this has deployed.

## Tasks & Acceptance

- [ ] Read the Mongoose 9 migration guide; list each breaking change with the
      files it touches.
- [ ] Upgrade mongoose, `@nestjs/mongoose`, the backend `mongodb` and the
      `mongodb@^6` override (to `^7.8.0`); lockfile regenerated.
- [ ] `check:all` and the full `test:db:local` green.
- [ ] `srv-connection-guard.ts`, its spec, its uses and the
      `GHSA-qmhq-mh7j-xr7c` ignore entry removed; dependency-history entry.

## Decisions

- 2026-12-09: the SRV advisory is mitigated by refusing `mongodb+srv://` at
  every app and release-step connection until this lands
  (`docs/decisions/dependency-history.md`, same date).

## Open questions

- Non-blocking: whether to move production back to `mongodb+srv://` afterwards
  (it follows Atlas host changes by itself) or keep the seed list.
