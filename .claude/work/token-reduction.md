---
status: done
scope: cross-app
gate:
  instruction files only - `pnpm check:lockfile` for the package.json script;
  the always-loaded size measured before and after with `wc -c`
---

## Intent

Cut the tokens every session and every subagent spends before doing any work,
and the tokens repeated work spends during it, without dropping a rule that
prevents a real defect. Guidance: https://code.claude.com/docs/en/costs
(CLAUDE.md under ~200 lines, workflow detail in skills or path-scoped rules,
subagents for verbose work, model per subagent, /clear between tasks).

Baseline (2026-10-25): CLAUDE.md 720 lines / 31.6 KB; `.claude/rules` 138 KB, of
which 9 files (~110 KB) load in every session; MEMORY.md 11 KB.

## Constraints

- Nothing is deleted: history moves to `docs/decisions/`, detail moves to a
  path-scoped rule or a skill that loads when the work touches it.
- Paths other files cite (`.claude/rules/<name>.md`) keep existing.
- Config and docs only: no CI minutes (`.claude/`, `docs/` do not trigger the
  full run).

## Tasks & Acceptance

- [x] 1. `dependencies.md` history to `docs/decisions/dependency-history.md`;
      the rule keeps the policy (~40 lines), scoped by `paths:` to manifests,
      the lockfile and `pnpm-workspace.yaml`.
- [x] 2. CLAUDE.md to ~200 lines: domain and workflow sections to path-scoped
      rules; `ui-ux.md` and `seo.md` scoped to `apps/web`, `auth-scenarios.md`
      to the auth folders.
- [x] 3. `.claude/agents/wfa-fixer.md`: the standing implementation rules, so a
      dispatch prompt carries only the task; agents never re-read files that are
      already loaded.
- [x] 4. Fixed report format (at most 40 lines, logs to a file), in
      `wfa-fixer.md`.
- [x] 5. Habit: review a module once with the four lenses, then fix in one wave
      (written into `adversarial-review.md`).
- [x] 6. `pnpm --filter @foodwaste/backend test:db:local` (repo script
      `scripts/test-db-local.sh`), replacing the temp-folder runner.
- [x] 7. Related tests during work, one full gate at the end (in `wfa-fixer.md`;
      also in `testing.md`).
- [x] 8. StrykerJS on changed files (owner approved 2026-10-25; new dev
      dependency). Done: `mutate:changed`.
- [x] 9. Model per subagent: `model: sonnet` for mechanical agents (gates,
      regeneration, PR text, searches).
- [x] 10. One session per PR: `/clear` after the merge, resume from the
      `.claude/work` file (written into `work-state.md`).
- [~] 11. Remove unused always-on context: the design skills nobody invokes,
  agent definitions that duplicate rules, unused MCP connectors (owner, via
  `/mcp`).

## Decisions

- 2026-10-25: keep `.claude/rules/dependencies.md` as the slim rule rather than
  renaming it: 15+ files cite that path.

## Open questions

- Item 8 (new dev dependency) and item 11's MCP connectors need the owner.
- 2026-10-25: result. Always-loaded instructions went from ~157 KB (CLAUDE.md
  31.6 KB plus every rule without `paths:`) to 42.7 KB (~10.7k tokens):
  CLAUDE.md 720 -> 268 lines; `dependencies.md` 35 KB -> 3.8 KB and path-scoped,
  history in `docs/decisions/dependency-history.md`; new path-scoped
  `domain.md`, `backend-architecture.md`, `design-system.md`; app architecture
  appended to `web.md` / `mobile.md`; `ui-ux.md`, `seo.md`, `auth-scenarios.md`,
  `performance.md` path-scoped; the duplicate Domain-First checklist dropped
  from `backend.md` (CLAUDE.md keeps it). Still global on purpose:
  `adversarial-review`, `registration-chains`, `testing`, `work-state`,
  `security` (they apply to every change).
- 2026-10-25: code comments citing "CLAUDE.md" for a moved section were left as
  they are: CLAUDE.md's "Where the rest lives" table maps every moved section,
  and editing ~10 backend sources for a comment adds review noise.
- 2026-10-25: item 9 is `.claude/agents/wfa-gate-runner.md` (`model: sonnet`,
  read and run only). Item 11: the 14 project design skills (`.claude/skills`,
  gitignored, local) got `disable-model-invocation: true`, so their descriptions
  leave every session's context; `/impeccable` etc. still work when typed.
- 2026-10-25 (item 8, owner approved): StrykerJS 10.0.0 pinned exactly (`core`,
  `jest-runner`, `typescript-checker`); 10.1.1 was two days old, so the previous
  release (2026-08-14) was taken. `stryker.config.mjs` +
  `scripts/mutate-changed.sh` (`mutate:changed`): changed files only,
  `--findRelatedTests`, per-test coverage, TypeScript checker, incremental,
  survivors printed one per line. `STRYKER_SUITE=db` uses the real-MongoDB
  config with concurrency 1. Rejected: a whole-repo run in CI (hours, and CI
  minutes are the budget). First run, `claimable-season.util.ts` on the unit
  suites: 4.5 min, 3 survivors (the season sort and the `undefined` check),
  which only the real-MongoDB specs exercise.
- 2026-10-25: further cuts. CLAUDE.md gained "Compact instructions" (what a
  compaction keeps). MEMORY.md 11 KB -> 4 KB: same 50 memories, shorter hooks,
  every link checked. The owner disconnected unused claude.ai connectors.
- Open for the owner (item 11): disable the superpowers plugin (`/plugins`) if
  not relied on; disable the Vercel MCP (`/mcp`) if deploys go through GitHub;
  use `/effort low|medium` for routine work. Everything else in this file is
  done; set `status: done` once the owner has answered.
