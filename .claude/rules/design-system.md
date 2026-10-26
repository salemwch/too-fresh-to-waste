---
paths:
  - 'apps/web/**/*.tsx'
  - 'apps/web/**/*.css'
  - 'apps/web/tailwind.config.ts'
  - 'apps/mobile/src/**/*.tsx'
  - 'apps/mobile/src/**/*.styles.ts'
  - 'apps/mobile/src/design-system/**'
  - 'packages/ui/**'
  - 'DESIGN*.md'
---

# Frontend Design System - DESIGN.md is binding

**All UI work is governed by [`DESIGN.md`](./DESIGN.md).** Read it before
writing any component, screen, or style. It is the single source of truth for
colour, typography, spacing, sizing, radius, elevation, motion, states,
responsive behaviour, RTL, accessibility, component anatomy, and UX behaviour.

**Before any UI task:**

1. Read `DESIGN.md` §14 (UX Standards) for a screen, or §13 (Component
   Standards) for a component.
2. Use only approved tokens. Never invent a colour, spacing, radius or shadow
   value.
3. Check §19 (Known Exceptions) - several rules describe a target the code has
   not reached yet, and §19 says which.

**Before reporting any UI work complete**, run the §18 Pre-Completion
Self-Review in full. It covers visual, UX, engineering, accessibility and
localization (en / fr / ar + RTL). This is mandatory, not advisory.

**Introducing a new design decision** (a new token value, component, variant, or
interaction pattern) is a governance event. Follow §20: decide whether it
belongs in the system, update the token/component rule and `DESIGN.md`
**first**, then implement. Never ship a reusable decision only inside one page.

**Deliberate deviations go in §19 Known Exceptions.** An undocumented deviation
is a defect.

**For the current state, read
[`DESIGN_SYSTEM_MIGRATION_FINAL_REPORT.md`](./DESIGN_SYSTEM_MIGRATION_FINAL_REPORT.md).**
It supersedes the counts in [`DESIGN_AUDIT_REPORT.md`](./DESIGN_AUDIT_REPORT.md)
(web) and [`MOBILE_DESIGN_AUDIT_REPORT.md`](./MOBILE_DESIGN_AUDIT_REPORT.md)
(mobile), both of which describe the codebase **before** the migration and are
kept as history.

`DESIGN.md` §19 remains the authoritative status of every exception.

**§19-E1 and §19-E5 are resolved.** This file previously warned that dark mode
could not render and that Tailwind's numeric spacing keys were overridden, so
`p-4` meant 24px. Both were fixed on 2026-08-24 and re-verified at HEAD: `body`
uses `bg-background text-foreground`, and `tailwind.config.ts` defines only the
named scale, so **`p-4` is Tailwind's default 16px**. Do not code around either.

What does affect everyday work:

- **Mobile production is light-only.** `DARK_MODE_ENABLED = false` in
  `design-system/providers/themeRollout.ts`; `App.tsx` passes `lockToLight`. The
  dark palette and its half of the snapshot matrix still exist and are tested,
  but dark mode has **never been verified on a device**. Do not enable it
  without that pass. (§19-E27)
- **Web visual coverage is component-deep, not route-wide.** 192 Playwright
  baselines exist (`pnpm --filter @foodwaste/web test:visual`) covering 13
  components across 12 viewport x theme x locale combinations, but only **3
  routes**. No authenticated route has a baseline. (§19-E17, §19-E30)
- **Mobile spacing and typography are partially migrated**, not finished: the
  residue is values with no token (6/10/14 px spacing, 11/13/15 px type). Adding
  one is a §20 governance event, not a local decision.
- **Mobile radius is not migrated**, and the web/mobile radius scales are still
  transposed. §6.1 declares mobile's canonical; the code does not follow it yet.
  (§19-E6)
- **Decisions, not defects:** D4, D5, D6 and D8 in
  [`DESIGN_DECISIONS_PENDING.md`](./DESIGN_DECISIONS_PENDING.md) are verified
  real and deliberately unimplemented - each needs a product, brand or design
  call. D1, D2, D3 and D7 are resolved.

> **Note on `.claude/rules/ui-ux.md`:** it is stale on fonts, the component
> list, the `secondary` value, and the status-badge pattern. Where it disagrees
> with `DESIGN.md`, `DESIGN.md` wins. See `DESIGN.md` §21 for each contradiction
> and its resolution.
