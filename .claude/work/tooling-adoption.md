---
status: done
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

- [x] 1. API contract check: backend integration specs validate response bodies
      against `packages/shared/openapi.json` (Ajv, schema from the spec), for
      the routes they already call. Acceptance: a double-wrapped envelope or a
      missing required field fails a spec; ADR. Done 469abe6f (ADR 0001; broken
      on purpose: double wrap, dropped field, wrong type all fail).
- [x] 2. dependency-cruiser: mobile layering (design-system never imports
      features; atoms/molecules never import services, toast, i18n chains),
      known violations baselined, `check:deps` script in lint. Acceptance: a new
      atom importing a feature fails `check:deps`; ADR. Done 95606d4d (ADR
      0003); the 7 baselined breaches fixed in 7b4c6839, both baselines empty.
- [x] 3. context7 MCP (library docs on demand) in the project MCP config.
      Acceptance: docs lookup works in a session; ADR notes what leaves the
      machine (library names and questions only). Done 2026-11-01: a live lookup
      (Maestro install docs) answered from `/mobile-dev-inc/maestro-docs`.
- [x] 4. Maestro flows for the release device pass (notification permission,
      Offers channel notice, sign-up 360x800, ar RTL, largest text). Needs the
      owner to install the Maestro CLI. Acceptance: one command runs them on the
      OPPO. Partly done cbbdcb06 (`test:device`): Arabic RTL green; largest text
      green at scale 1.0 only (ColorOS refuses `settings put system font_scale`
      over adb); Offers-channel flow opt-in until favourite-back consent is
      granted; signed-out flows unrun. - moved to docs/owner-checklist.md
      (2026-12-07)
- [x] 5. Reassure render-performance baselines for Home, OfferCard, lists. Done
      1a8e304d (ADR 0004; memo, useCallback and useMemo breaks each fail).
- [ ] 6. `@axe-core/playwright` accessibility checks, with web admin task 12.
- [ ] 7. BullMQ migration from Bull 4: design + ADR first (risky; owner confirms
      before code).

## Decisions

- 2026-11-01: Maestro CLI pinned to 2.11.0 (2.12.0 is 6 days old, under the
  7-day cooldown Dependabot uses). Its official MCP server (`maestro mcp`, per
  maestro-docs `introduction/get-started/maestro-mcp.md`) is how Claude drives
  the OPPO: one tool for repeatable flows and for exploratory checks.
  mobile-next/mobile-mcp (Apache-2.0) rejected for now: a second tool doing the
  same adb + UI Automator work.
- 2026-11-01: bamlab/flashlight rejected: no release since v0.18.0 (2024-07-04).
  Reassure (task 5) gates render counts instead.
- 2026-11-01: oraios/serena not adopted: Claude Code has a built-in LSP tool for
  symbol navigation, so it would add a Python runtime for the same job.
- 2026-11-01: secret scanning already exists (`.gitleaks.toml`,
  `scripts/ci/secrets-*.sh`), dependency-cruiser already guards the backend;
  task 2 extends it to mobile instead of adding a tool.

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
- Non-blocking (found by task 1, not started): `GET /offers/{id}` sends the raw
  offer document, including the populated merchant e-mail;
  `POST /favorites/bulk/add` puts the raw `error.message` in each failed result;
  the `PATCH /offers/{id}` family has no response DTO; 8 analytics/audit
  response DTOs have invalid `type:` strings in openapi.json.
- Non-blocking (found by the OfferCard cleanup): `ThemeProvider` builds a new
  context value every render, so every `theme`-keyed memo misses when it
  re-renders; `SkeletonOfferCard` keeps an unused horizontal branch.
- Non-blocking (found by the Maestro flows, 2026-11-01): SIGSEGV in Fabric
  `MountingCoordinator::pullTransaction` when Maestro cold-starts the debug
  build and reads the screen (3 of 5 runs); release build and TalkBack not yet
  checked. Settings "Notifications" card fetches preferences in a `useEffect` on
  every visit, no cache, spinner over 15 s on production, no error state.

## Closed (2026-12-06 audit)

Items 1-3 and 5 in master. Items 4 (Maestro flows), 6 (axe) and 7 (BullMQ) moved
to the open-work list. What is left is in `open-work-2026-11-12.md` (owner steps
and code items), not here.
