---
paths:
  - 'apps/**/*.ts'
  - 'apps/**/*.tsx'
---

# Performance Standards

Speed and smoothness are a **product requirement**, not an optimisation pass.
Every change is a performance decision. A refactor that costs renders is a
regression, however much cleaner it reads.

---

## Non-Negotiables

1. **No new allocations in render.** `?? []`, `?? {}`, inline object/array
   literals and inline arrow props all create a new identity every render, which
   invalidates every `useMemo`/`React.memo` downstream. Use a frozen
   module-level constant — see `NO_OFFERS` in
   `features/search/utils/groupOffers.ts`.
2. **Stable callback identity into memoised children.** A `React.memo` component
   whose handler is recreated each render is not memoised. `useCallback` the
   handler, or the memo is decoration.
3. **One request per thing.** Dedupe through the React Query key. If two paths
   fetch the same data, seed the cache from the one that already ran rather than
   letting both fire — see `syncCurrentUserAsync` seeding `['auth','me']`.
4. **`staleTime` on every query.** Without it, screen focus refires requests
   that return what you already have. Use the `Freshness` presets.
5. **Keep the module graph shallow.** A component that renders a name must not
   drag in toast, vector-icons and i18n. Prefer `apiClient` over service
   wrappers that pull error/toast chains into every consumer.
6. **Select only what you render.** Backend: `.select()` / `.lean()`. Client:
   React Query `select`. Never fetch a field to throw it away.
7. **No N+1.** Batch or populate in a single call.

---

## No visible wait (owner rule, 2026-11-01)

A spinner is a bad answer to a wait. Every wait is designed away first, and
whatever is left follows DESIGN.md §15.3. In order of preference:

1. **Make it not a wait.** Read ahead (`prefetchQuery` on focus, on the screen
   before, on the page before - `ProfileScreen` for Settings, `LoyaltyScreen`
   for the referral link, `DiscountClaimModal` for "Show more"), seed the cache
   from a request that already ran, or keep stale data on screen while it
   refreshes.
2. **Answer at once.** An action that practically cannot fail (a consent, a
   switch, a favourite) writes the cache in `onMutate`, closes or flips at once,
   saves in the background, rolls back in `onError` and says so in a toast -
   `useDecideFavoriteBack`, `useLeaderboardConsent`. **Never** for money, stock,
   orders or claims. A switch ignores a second tap while its save runs (it is
   disabled, so a rollback cannot race). A rollback is written only while the
   cache still holds this answer, and the server's answer never lands in a cache
   sign-out cleared or over a later answer. A mutation that says its own failure
   sets `meta: OWN_ERROR_UI_META`, so the global handler does not toast first. A
   dismissal ("Not now") that fails is only logged.
3. **Under 300 ms, nothing.** `LOADING_STATE_DELAY_MS`: skeletons spread
   `useSkeletonReveal()` on their root (place held, opacity 0, silent to a
   screen reader); background work uses `BusyIndicator`.
4. **Past 300 ms, a skeleton the shape of what is coming** (`SkeletonRows`, the
   screen skeletons), never a centred spinner or a "Loading..." line.
5. **Pull to refresh spins only for a pull:** `usePullToRefresh`, never
   `refreshing={isRefetching}` (true for every focus, poll and invalidation).
6. **Cold start:** the Android launch screen holds until the first screen draws
   (`LaunchScreenModule`); `LaunchView` covers what is left. No spinner.

What keeps its spinner is a button's own feedback after a tap whose answer
decides what the user sees next, or whose input must survive a refusal:

- moves money, stock or an order (pay, place order, claim, pick up, deliver,
  accept, unassign, fail a delivery);
- sends a code or changes a credential;
- signs in or creates the account;
- ends the session or the account (sign out, delete);
- hands the user their data (export);
- sends what the user wrote or chose (a review, a report, a post link);
- recovers the app's storage;
- "use my location" (a GPS fix cannot be prefetched).

A button whose wait is only the phone's own steps, or a retry that the screen's
skeleton already covers, gets no spinner. Adding any other
`<ActivityIndicator>`, or a `loading` prop on a `*Button`, `Avatar` or `Card`,
needs a category in `spinnerAllowlist.test.ts`, which pins each file and its
count. Offline, a paused query with nothing cached shows the screen's error
state with Retry, never its empty state or an endless skeleton.

---

## Lists

Long lists are where mobile jank shows first.

- `FlashList` for anything unbounded; `keyExtractor` always.
- Horizontal carousels: tune `windowSize`, `maxToRenderPerBatch`,
  `initialNumToRender`, and set `removeClippedSubviews`.
- Row components: `React.memo`, with a stable `renderItem` via `useCallback`.
- `contentContainerStyle` as a memoised object when it cannot come from a
  `StyleSheet` entry (FlashList types it as a single object).

---

## Animation

- Prefer `transform` over animating layout properties.
- Keep animation off the JS thread where the API allows it.
- Under edge-to-edge, never pass `translucent`/`backgroundColor` to `StatusBar`
  (no-ops that hit RN's deprecated path).

---

## Decomposition

When splitting a screen:

- The extracted child must not re-render more often than the code it replaced.
- Props must be stable — pass memoised callbacks and values, not fresh literals.
- Prefer moving _pure_ logic out first (mappers, geometry, grouping): zero
  render cost, and it makes the component work verifiable.

---

## Verification

Mobile render counts have a local gate:
`pnpm --filter @foodwaste/mobile test:perf --baseline` on the code before the
change, then `test:perf` after it; it fails when a render count goes up
(`docs/decisions/0004-reassure-render-baselines.md`). It covers OfferCard, the
Home carousel and the Search list only. Before reporting a UI change done,
reason explicitly about: what re-renders now that did not before, what allocates
per render, and how many requests the screen makes on mount and on focus.
