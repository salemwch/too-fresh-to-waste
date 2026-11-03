# 0004 - Reassure render-count baselines for the mobile app

- Status: accepted (2026-11-01)
- Spec: `.claude/work/tooling-adoption.md` task 5
- Scope: `apps/mobile` (`test:perf`, `jest.perf.config.js`,
  `src/**/__perf__/*.perf-test.tsx`, `src/test-utils/perf/`)

## Context

`.claude/rules/performance.md` makes render cost a product requirement (stable
callbacks into memoised children, no new allocations in render, memoised list
rows) and said there was no automated gate: a refactor that drops a `memo` or a
`useCallback` type-checks, passes every unit test and ships. The OfferCard,
favourites and Home carousel work of October each fixed one such regression by
hand.

## Options

1. **Reassure** (callstack/reassure, MIT, all five packages): wraps the tree in
   a `React.Profiler`, mounts it N times through @testing-library/react-native,
   records commit count and duration per run, and compares a current run with a
   baseline file. Runs in the existing Jest + RNTL setup, no device.
2. **Own Profiler helper**: the same idea in about 50 lines, but the statistics,
   report and baseline/compare workflow would be ours to keep.
3. **Device profiling** (Flashlight, Android Studio): real frame timings, but
   needs the OPPO or an emulator per run and is not deterministic.

## Decision

Option 1, `reassure` **1.6.0** pinned exactly as a mobile devDependency. 1.6.1
(2026-10-21) was under two weeks old; 1.6.0 (2026-07-22) supports React

> = 18 (peer), works with React 19.2.3, RN 0.87.1, Jest 29.7 and RNTL 13.3.3 as
> installed here. New transitive packages: `mathjs`, `simple-git`, `chalk` 4,
> `react-test-config` (by the RNTL maintainer), `ts-markdown-builder`,
> `ts-regex-builder`; none in the mobile production tree
> (`pnpm --filter @foodwaste/mobile why reassure -P` is empty) and the release
> bundle check passes.

Docs read (through context7, ADR 0002): the Reassure docs (API:
`measureRenders`, `configure`, CLI `--baseline`, `TEST_RUNNER_ARGS`) and the
1.6.0 sources of `measure-renders` and `compare`.

### Render counts gate; durations do not

A commit count is a property of the code: the same tree, props and scenario
commit the same number of times on any machine (every test here records the same
count in all 10 runs, and the runner fails if one does not). A duration is a
property of the machine at that moment; on this Windows PC the same test moves
by tens of percent between runs, so a duration gate would either fail at random
or need a threshold too wide to catch anything. Reassure still prints durations
and flags significant changes; `scripts/perf-test.js` fails only on a count that
went up, a baseline test that is missing, or a count that varies between runs of
one test.

### The render probe

Reassure counts commits under one Profiler. A wasted render of a memoised child
is not a commit of its own: whatever re-renders it is inside the Profiler too,
so dropping `memo` from OfferCard leaves the count unchanged. The perf setup
therefore probes OfferCard (`src/test-utils/perf/renderProbe.tsx`): a commit in
which a card rendered triggers one extra commit, and the probe keeps the export
exactly as memoised as the source made it. Scenarios are shaped so that no card
should render (same props again, a prop the cards do not read); the probe sees
whether any did, not how many (the extra commit is batched).

Proven on 2026-11-01, each change restored byte-identical afterwards:

| Change                                                | Test                    | Count   |
| ----------------------------------------------------- | ----------------------- | ------- |
| `memo` removed from OfferCard                         | OfferCard same props    | 4 -> 6  |
| `useCallback` removed from HomeOfferSection's handler | Home background refetch | 4 -> 6  |
| `useMemo` removed from SearchScreen's offer grouping  | Search list refetch     | 8 -> 10 |

## Consequences

- `pnpm --filter @foodwaste/mobile test:perf --baseline` on the code to compare
  against, then `pnpm --filter @foodwaste/mobile test:perf` after the change.
  Results live in `apps/mobile/.reassure/` (gitignored): a baseline belongs to
  the machine that recorded it. No CI job (CI minutes, CLAUDE.md); about 15 s a
  run locally.
- `pnpm test` never runs them: the unit config ignores `__perf__/` and
  `*.perf-test.*`, and the perf config has its own `testMatch`, setup and
  minimum-tests floor (5, the perf tests it runs; added 2026-11-03 because
  `check:jest-floors` requires one in every config).
- A count must not depend on how long a run takes. FlatList batches its cell
  update on a 50 ms timer after a re-render, and that commit fell inside or
  outside the measurement depending on machine speed: the same test measured 4
  and 5 renders in one run (2026-11-03). `createRerenderHarness` now waits past
  it inside `act` after every re-render. A new scenario that re-renders a list
  some other way waits the same; `test:perf` fails a test whose counts differ
  between its runs.
- What it cannot see: frame timing on a device; FlashList 1.x re-rendering
  visible cells, which it does only when an item or `extraData` changes (an
  unstable `renderItem` on the Search list is not observable there); a component
  nobody probed. A new perf test that guards a different component adds that
  component to the probe in `jest.perf.setup.js`.
- Side effect on the lockfile: Reassure's `pretty-format` 30.5 brought
  `react-is` 19.3.1 into the tree, and pnpm's peer dedupe now resolves web's
  `recharts` peer to it (was 19.2.4). Pinned back by declaring `react-is` 19.2.4
  in `apps/web` (recharts asks the app to provide that peer; an override cannot
  steer peer resolution), so a test-only tool changes nothing the web ships.
- Removal: delete the `reassure` devDependency, `test:perf`,
  `scripts/perf-test.js`, `jest.perf.*.js`, `src/test-utils/perf/`, the
  `__perf__` folders and their knip entry.
