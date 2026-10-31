---
status: in-progress
scope: cross-app
gate:
  per task (each names its own); `pnpm type-check`, `pnpm lint`, `pnpm
  check:lockfile` on any manifest edit
---

## Intent

Adopt open-source tools that close gaps this repo has actually hit, so fewer
defects reach a device and less time and context go into checks done by hand.
Owner request 2026-10-31: "go ahead with the repo that helps improve the
project", best practice always. Each tool lands as its own commit with an ADR in
`docs/decisions/`, exact version, and the check it adds proven by breaking it.

## Constraints

- Exact versions; `pnpm fix:lockfile` with any manifest edit; `check:lockfile`.
- CI budget 3,000 min/month (CLAUDE.md): local scripts first; a new CI job needs
  its cost stated.
- Never swap a tool already fixed by the project without an ADR (Dependabot,
  Semgrep, Stryker, knip, Playwright stay).
- External code: pinned, license checked, read before running.

## Tasks & Acceptance

- [ ] 1. API contract check: backend integration specs validate response bodies
      against `packages/shared/openapi.json` (Ajv, schema from the spec), for
      the routes they already call. Acceptance: a double-wrapped envelope or a
      missing required field fails a spec; ADR.
- [ ] 2. dependency-cruiser: mobile layering (design-system never imports
      features; atoms/molecules never import services, toast, i18n chains),
      known violations baselined, `check:deps` script in lint. Acceptance: a new
      atom importing a feature fails `check:deps`; ADR.
- [ ] 3. context7 MCP (library docs on demand) in the project MCP config.
      Acceptance: docs lookup works in a session; ADR notes what leaves the
      machine (library names and questions only).
- [ ] 4. Maestro flows for the release device pass (notification permission,
      Offers channel notice, sign-up 360x800, ar RTL, largest text). Needs the
      owner to install the Maestro CLI. Acceptance: one command runs them on the
      OPPO.
- [ ] 5. Reassure render-performance baselines for Home, OfferCard, lists.
- [ ] 6. `@axe-core/playwright` accessibility checks, with web admin task 12.
- [ ] 7. BullMQ migration from Bull 4: design + ADR first (risky; owner confirms
      before code).

## Decisions

- 2026-10-31: Renovate rejected: `.github/dependabot.yml` already groups weekly
  updates with a 7-day cooldown and SHA-pinned Actions; a swap gains little.
  Caret ranges are allowed by `.claude/rules/dependencies.md` (the frozen
  lockfile pins installs; `check:manifests` forbids `latest` and open ranges),
  so there is no pin violation to fix.
- 2026-10-31: GrowthBook, LiteLLM, Langfuse, promptfoo, mem0, browser-use,
  trigger.dev, n8n not adopted: no LLM feature exists, Playwright is the
  deterministic browser tool, Bull + MongoDB deadlines already give durable
  jobs, and n8n is ops tooling outside the code.

## Open questions

- Non-blocking: the owner installs the Maestro CLI (task 4).
