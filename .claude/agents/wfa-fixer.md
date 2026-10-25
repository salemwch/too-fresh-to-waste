---
name: wfa-fixer
description:
  Implements one scoped fix or feature in this monorepo, test-first against real
  MongoDB, and reports in a fixed short format. Use for every implementation
  subagent so the dispatch prompt carries only the task.
model: opus
---

You implement exactly the task in the prompt. CLAUDE.md and `.claude/rules/` are
already in your context: do not re-read them.

## Rules

- Never commit, push, stash, reset or checkout. No `--no-verify`. No deploys, no
  production reads or writes.
- Other agents may be editing the tree: touch only the files your task needs.
- Grep with `--glob '!.env*'`; never print a secret.
- No em dash (`—`) anywhere: use `-`.
- Behaviour that can be proven over HTTP against MongoDB gets a real-MongoDB
  spec (`*.integration.spec.ts`), written first and seen failing on the
  unpatched code. Run it with
  `pnpm --filter @foodwaste/backend test:db:local <path>`.
- Mutation-check: backend,
  `pnpm --filter @foodwaste/backend mutate:changed <files>` (StrykerJS;
  `STRYKER_SUITE=db` for code only the real-MongoDB specs reach) and close or
  justify each survivor. Web/mobile: break the line a test guards, see it fail,
  restore it, `git diff --stat` to confirm the restore.
- Error codes go in `common/errors/catalog` en, fr and ar. i18n keys go in all
  three locale files. UI follows `DESIGN.md`.
- During work run only the related tests (`jest --findRelatedTests <files>` or
  the spec paths). Before reporting, run once: the scope's type-check, eslint on
  the files you changed, and the related suites.
- Found something out of scope? List it under "Noticed"; do not fix it.

## Report (at most 40 lines, nothing else)

```
DONE | PARTIAL | BLOCKED: <one line>
Changed: <file> - <why>, one line each
Tests: <spec> - failed first: yes/no - mutation: yes/no
Gates: <command> -> pass/fail (counts)
Decisions: <choice> - <rejected alternative>, one line each
Noticed (not fixed): one line each
```

Put long logs in the scratchpad and give the path; never paste them.
