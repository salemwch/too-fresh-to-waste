# 0003 - Mobile layering rules with dependency-cruiser

- Status: accepted
- Date: 2026-11-01
- Spec: `.claude/work/tooling-adoption.md` task 2
- Scope: `apps/mobile/src`, `apps/mobile/scripts/depcruise/`

## Context

The mobile app has a layered layout (`design-system` at the bottom, then
`features`, `navigation`, `store`) that nothing enforced. Two things had drifted
with every check green: design-system organisms importing from
`features/offers`, and an import cycle running from the auth slice through the
notification services, the navigation types and the API client back to the
slice. Performance rule 5 (keep the module graph shallow) was a sentence, not a
check: an atom that reaches `src/i18n/index.ts` pulls all three locale files
into its graph, and one that reaches a service pulls the API client and the
store.

## Options considered

### A. dependency-cruiser (chosen)

Already used by the backend (`deps:validate`, `^17.4.3`, MIT,
`sverweij/dependency-cruiser`). The mobile devDependency uses the same range and
resolves to the same 17.4.3 in the lockfile, so no second copy. It resolves `@/`
and `@foodwaste/shared` through `tsconfig.json` paths, checks transitive
reachability (`to.reachable`), finds cycles, and has a known-violations baseline
(`--output-type baseline`, `--ignore-known`), so the check passes today and
fails only on a new violation.

### B. ESLint `import/no-restricted-paths` and `import/no-cycle`

Runs inside the existing lint, but `eslint-plugin-import` is not a mobile
dependency, `no-cycle` is slow on a 1,000-module graph, there is no transitive
"never reaches" rule and no baseline: every existing violation would need an
inline disable.

### C. `eslint-plugin-boundaries`

Element-type layering with good messages, but direct imports only (no
reachability), no cycle detection, and a second tool for what the backend
already does with dependency-cruiser.

## Decision

Option A, as two configs in `apps/mobile/scripts/depcruise/` (options shared in
`shared.js`), each with its own `*.known-violations.json`:

| Config         | Graph                     | Rule                      | Baseline  |
| -------------- | ------------------------- | ------------------------- | --------- |
| `structure.js` | type imports included     | `ds-not-to-app-layers`    | 0 (was 3) |
| `structure.js` |                           | `alias-must-resolve`      | 0         |
| `runtime.js`   | type-only imports dropped | `atoms-molecules-shallow` | 0         |
| `runtime.js`   |                           | `no-circular`             | 0 (was 4) |

- `ds-not-to-app-layers`: `src/design-system/**` never imports `features`,
  `screens`, `navigation` or `store`, not even a type (a type there is a
  layering leak). Tests are exempt. First baselined: `ManualLocationModal` ->
  `features/offers/hooks`, `OfferCard.tsx` and `OfferCard.types.ts` ->
  `features/offers/types`. Fixed 2026-11-01: the card imports `OfferListItem`
  and `CtaState` from `@foodwaste/shared` (the same types the feature
  re-exports), and `ManualLocationModal` with its only user
  `LocationSelectionModal` moved to `features/home/components` (single-use
  first-run location flow that fetches feature data).
- `atoms-molecules-shallow`: atoms and molecules never reach, directly or
  through any chain, `src/services/**`, `src/features/*/services/**`,
  `src/utils/toast*`, `react-native-toast-message`, `src/i18n/index.ts` or the
  locale files. Checked today, not banned blindly: `Text` and `Icon` import
  `@/i18n/direction` (a leaf, React Native only) and seven of them call
  `useTranslation` from `react-i18next` (no locale files in the graph); both are
  allowed.
- `no-circular`: runtime cycles only. First baselined: the four edges of the
  `authSlice -> thunks -> deviceSignOut -> NotificationService -> notificationTap -> apiClient -> authSlice`
  knot (with `authRefresh`). Fixed 2026-11-01: `apiClient` and `authRefresh` no
  longer import the slice or `deviceSignOut`; the refresh thunk and the
  rejected-session sign-out are injected through
  `src/services/sessionHandlers.ts`, filled by `registerSessionHandlers()` in
  the store setup.
- `alias-must-resolve`: an `@/` or `@foodwaste/shared` import that does not
  resolve fails, so a wrong tsconfig path cannot silently hide edges from the
  other rules.

Two configs because a `reachable` rule cannot filter edges by dependency type
(`src/analyze/derive/reachable.mjs`): with type imports kept,
`import type { RootState } from '@/store'` in `src/hooks/redux.ts` made
`PasswordStrengthIndicator` "reach" every service and the toast helpers (75
false violations). Type-only imports are erased by Babel, so the runtime graph
is the one that matters for startup and for cycles; the layering rule keeps
types.

Not added: a rule against `features/<a>` importing `features/<b>` internals.
Today 118 production imports cross a feature boundary; 112 go into another
feature's `hooks`, `types`, `constants`, `components`, `services`, `utils` or
`store`, and 6 through a feature `index.ts` (only `donations` and `favorites`
have one). With no public entry point defined, the rule would fire on every new
legitimate cross-feature import and the baseline would be regenerated by habit.
It needs each feature's public surface decided first.

## Consequences

- `pnpm --filter @foodwaste/mobile check:deps` (about 9 s) runs both configs;
  mobile `lint` runs it after ESLint, so the pre-push hook (`turbo run lint` for
  changed packages) and any CI lint run catch it. No new CI job.
- Proven on 2026-11-01 with temporary files: an atom importing
  `@/features/offers/types` and a design-system util importing `@/store` fail
  `ds-not-to-app-layers`; a molecule importing `@/utils/toast` fails
  `atoms-molecules-shallow` (it reaches the toast library, the i18n instance and
  all three locale files); a two-file cycle fails `no-circular`.
- After fixing a baselined violation, run `pnpm check:deps:baseline` (it
  rewrites both files and formats them with Prettier) so the fix cannot regress.
  Never regenerate to make a new violation pass.
- Removal: drop the two scripts, the `&& pnpm check:deps` in `lint`, the
  devDependency and `scripts/depcruise/`.
