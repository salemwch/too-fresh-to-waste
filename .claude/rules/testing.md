# Testing Standards

A test suite that only proves the happy path works is not coverage — it is
decoration. Every unit must be tested against **every scenario that can actually
occur**, success and failure, so no real input can break it in production.

---

## Enumerate before writing

For each unit, list the cases first, then write one test per case:

| Category                   | What to cover                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| **Empty / absent**         | `[]`, `null`, `undefined`, no data yet, first render                                           |
| **Malformed**              | missing fields, wrong shape from a native module or backend, unparseable dates producing `NaN` |
| **Boundaries**             | exactly at a cutoff, one either side, zero, the last item                                      |
| **Transitions**            | A → B → A, data arriving late, a list changing underneath the component                        |
| **Idempotence**            | the same event fired repeatedly must not compound                                              |
| **Unavailable dependency** | ref not attached, query still loading, request failed                                          |
| **Actor variants**         | consumer vs driver, in-list vs not, each `authProvider`, every terminal status                 |

Actor variants are non-negotiable — see `.claude/rules/auth-scenarios.md` and
the Scenario Coverage table in CLAUDE.md.

---

## Rules

1. **A failed dependency leaves state unchanged.** Never half-applied: if a
   lookup fails, nothing is written, nothing moves. Assert that explicitly.
2. **Assert the reason a path is safe**, not merely that it "does not throw".
   `expect(fn).not.toThrow()` alone documents nothing.
3. **Name the behaviour, not the implementation.** "appears when the row scrolls
   out of view" survives a refactor; "sets userRowVisible to false" does not.
4. **Say when a branch is unreachable.** If a defensive guard cannot be hit by
   construction, write that in the comment rather than implying the test covers
   it.
5. **Mutation-check what matters.** Break the code, confirm the test fails, put
   it back. A test that passes against broken code is worse than none — it
   licenses the bug.
6. **Test the seam you actually changed.** When two paths must agree, drive both
   from the same table (`describe.each`) so they cannot drift.

---

## What good coverage caught here

Each of these was found by writing the failure case, not the happy one:

- `getCountdown` returned `{days: NaN, …}` for an unparseable date — `NaN <= 0`
  is `false`, so the guard let it through.
- The search dropdown skipped the zoom clamp that every other camera move
  applied.
- The leaderboard's floating bar never appeared for an off-screen row: React
  bails out of re-rendering when state is written with its current value, so a
  ref flipped in the same callback was never re-read.

---

## First run is its own test surface (mobile)

A device that has already run the app is not a new user's device. It has Redux
state in MMKV, a warm query cache, tokens in the Keychain, and granted
permissions. Nothing in the normal loop — dev builds, unit tests, a hot-reloaded
emulator — ever starts without those, so the first-run path is effectively
untested by default.

Emulators make it worse rather than better: the BlueStacks image **pre-grants
runtime permissions**, so permission-dependent branches cannot be reached there
at all. See `android_repro_rig_bluestacks` in project memory.

Three production bugs came from this in one week, each invisible locally and
each found only after a real Play Store install:

| Bug                                            | Why only on first run                                                                                                       |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Empty `<Stack.Navigator>` crash (`699633aa`)   | nothing persisted, so `flowState` was still `INITIALIZING`; a second launch rehydrates a real value and cannot reproduce it |
| Phantom Sentry timeout (`235663e4`)            | the local-cities early return fires before the race, leaving a timer armed — a success path, not a failure one              |
| Notification prompt at cold start (`c2b2deb1`) | Android 13+ gives one prompt per install; a device that already answered never shows it again                               |

**Before any release build, run the gate:**

```bash
pnpm --filter @foodwaste/mobile check:release-bundle   # Metro release bundle, ~1 min, no device
pnpm --filter @foodwaste/mobile check:fresh-install
```

`check:release-bundle` is the only check that runs code through Metro's resolver
and the app's Babel config: Jest loads a package's CommonJS build, Metro its ESM
one. zod 4 (`export * as core`) passed every test and failed
`bundleProductionRelease` on 2026-10-27. CI runs it whenever mobile is in scope,
which includes any `packages/` or lockfile change.

It force-stops the app, `pm clear`s it (wiping MMKV, AsyncStorage and Keychain
together), revokes every runtime permission, clears logcat, launches cold and
watches for fatal, unhandled and React-Native-error signatures. It is a release
gate, not a unit test — point it at the build you intend to ship.

It proves the app _launches_ cleanly, not that the first-run UI is right. Still
confirm by hand that the location chooser appears and that **no permission
dialog is shown before sign-in**.

The signed-in device pass (Arabic RTL, largest font, notification settings) is
`pnpm --filter @foodwaste/mobile test:device`: Maestro flows on the USB phone,
see `apps/mobile/.maestro/README.md`.

**When writing tests, model the cold state rather than the warm one.** The
navigator regression is covered without a device by driving the decision as a
pure predicate over every `AuthFlowState` — see
`navigation/__tests__/canRenderNavigator.test.ts`. Prefer that shape: extract
the decision, then assert it across the whole enum, so a state added later fails
in CI instead of in the Play Store.

---

## Running

```bash
pnpm --filter @foodwaste/mobile test
npx jest <pattern> --runInBand      # a single suite
```

Run `tsc --noEmit` **after** the last test file is written — running it earlier
means the type-checker never sees the new code.

## Run what the change can break, then the gate once

While working, run the related tests only (`jest --findRelatedTests <files>`, or
the spec paths; real MongoDB through
`pnpm --filter @foodwaste/backend test:db:local <path>`). The full suites run
once, at the end, as the gate for the scope. Running every suite after every
edit costs minutes and output without catching anything the final gate misses.

## Mutation testing is a command (backend)

`pnpm --filter @foodwaste/backend mutate:changed [files]` runs StrykerJS on the
**lines** the branch changed in the backend files it changed (unit suites;
`STRYKER_SUITE=db` runs the real-MongoDB suites, one runner at a time) and
prints every surviving mutant. Unchanged lines are never mutated: a whole
service under `STRYKER_SUITE=db` ran an hour for two edited lines (2026-10-31).
`MUTATE_WHOLE_FILE=1` mutates every line, and only when that is the task.
Changed lines miss one gap: a change can make an untouched line reachable. Once
a month, locally (not CI), run `MUTATE_WHOLE_FILE=1` over the critical modules
(orders, payments, the notification engine) with the unit suites; Stryker's
incremental report keeps the rerun to what changed since. A survivor is a line
no test would notice breaking: add the test or say why the line cannot matter.
Incremental: a rerun only re-tests what changed. Web and mobile still mutate by
hand (rule 5).
