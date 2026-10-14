---
status: draft
scope: cross-app
gate: >-
  staging smoke: liveness release.commit, login on web staging, one pickup order
  end to end, Redis maxmemory-policy noeviction in the boot log
---

# Staging environment (deferred until the hosting upgrade)

## Intent

A place where a merged change runs against real infrastructure before users see
it. Today every merge to master is a production release (Render `checksPass`,
Vercel production), so the first time a change meets a real Redis, a real Atlas
cluster or the real edge is in front of users. The 2026-10-14 finding that the
web domain had not moved since 2026-10-09 is the kind of fault staging exists to
surface before it matters.

Owner decision 2026-10-14: build it after the upgrade, not on free tiers. A
second free Render service shares the workspace's 750 free instance hours with
production and can suspend it until the month ends.

## Constraints

- **No production data in staging.** Seeded data only (`seed:admin`,
  `seed:loadtest` with `ALLOW_LOADTEST_SEED=true`). A copy of production would
  move personal data into a less protected place.
- **No shared secrets.** Staging gets its own `JWT_SECRET`,
  `JWT_REFRESH_SECRET`, ES256 key pair, Mongo user, Redis password and Sentry
  environment. A staging leak must not open production.
- **Same shape as production.** Same Docker image, `PROCESS_ROLE=all`, same
  `NODE_ENV=production`, Redis `noeviction`, Atlas replica set; only sizes and
  hostnames differ. Otherwise staging proves nothing about production.
- **Payments stay stubbed** (`PAYMENT_PROVIDER=stub`) unless Konnect provides a
  sandbox key.
- **Index gate applies:** `db:create-indexes` then `verify:indexes:strict`
  against the staging cluster on every schema change.

## Tasks & Acceptance

- [ ] Owner upgrades Render (and confirms the Atlas tier). Confirm prices at
      that time; none are assumed here.
- [ ] Atlas: separate project and cluster for staging, its own database user,
      network access limited to Render's egress.
- [ ] Render: `foodwaste-api-staging` web service from the same Dockerfile,
      auto-deploy from `master` on `checksPass`; its own Key Value with
      `maxmemory-policy noeviction` (see `docs/runbooks/redis-migration.md`).
- [ ] Production then deploys by promotion, not on every merge: Render manual
      deploy of the commit staging verified, or a `release` branch. Decision for
      the owner when this is built.
- [ ] Vercel: a `staging` custom environment (or the Preview environment)
      pointing at the staging API, with its own `JWT_ACCESS_PUBLIC_KEY`.
- [ ] `render.yaml` gains the staging service so it is reviewed as code.
- [ ] Sentry `environment=staging` on API and web, so its errors never page as
      production.
- [ ] Runbook `docs/runbooks/staging.md`: what it is, how to reset its data, how
      a release moves from staging to production.
- [ ] Acceptance: a commit merged to master reaches staging, passes the gate
      above, and only then reaches production.

## Decisions

1. **2026-10-14 - Deferred to the upgrade.** Free-tier staging rejected: shared
   free instance hours put production at risk, and free Render Key Value loses
   data on restart, so staging would not behave like production. A local
   docker-compose stack was offered as an interim and not chosen.

## Open questions

- Non-blocking: promotion model (manual Render deploy vs a `release` branch).
- Non-blocking: whether mobile gets a staging build flavour pointing at the
  staging API (the `staging` Gradle flavour exists; its `.env.staging` target
  would change).
