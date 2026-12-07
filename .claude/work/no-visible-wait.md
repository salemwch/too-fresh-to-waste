---
status: done
scope: mobile
gate: pnpm --filter @foodwaste/mobile test (+ type-check, check:deps)
---

## Intent

The owner, 2026-11-01: no screen should make the user wait with a spinner. A
wait under 300 ms shows nothing; a longer one shows a skeleton the shape of what
is coming (DESIGN.md §15.3); an action that practically cannot fail answers at
once (optimistic) and saves in the background.

## Constraints

- DESIGN.md §15.3 is the rule: < 300 ms nothing, 300 ms - 3 s skeleton matching
  the final layout, > 3 s skeleton plus a message, background refresh inline.
- Optimistic only for actions that practically cannot fail; never payments,
  orders, claims or anything that moves money or stock (§15.3).
- A button's own spinner after a tap is feedback, not a loading state: it stays
  (place order, pay, claim, pick up, deliver, send code, change password).
- Skeletons come from the existing primitives (`SkeletonBox`, `ShimmerBlock`,
  `useShimmerAnimation`) and reveal through `useSkeletonReveal` /
  `SkeletonReveal`; no new design values (§20).

## Tasks & Acceptance

- [x] "Yes, tell me" saves in the background; failure rolls back and says so
      (`9aff6e20`).
- [x] Settings: no spinner, skeleton only past 300 ms, Profile prefetches
      (`9aff6e20`).
- [x] Every existing skeleton (12 components, 16 screens) hidden for its first
      300 ms with its place held: `useSkeletonReveal` on each root.
- [x] Section spinners -> skeletons revealed past 300 ms: Search results
      dropdown, PlaceOffersBottomSheet, OrderSuccessModal, NeighborhoodSection,
      ReportProblemScreen, ManualLocationModal, LocationFilterModal search,
      DonationImpactScreen (`SkeletonRows`); Search map overlay ->
      `BusyIndicator`; FilterBottomSheet keeps its Apply label and hides only
      the count.
- [x] Read ahead: the referral link (`useReferralLink`, LoyaltyScreen prefetch),
      DiscountClaimModal's next "Show more" page.
- [x] Driver screens (DriverActiveOrder, DriverEarnings, DriverOrderDetail,
      DriverOrdersList): `DriverLoadingSkeleton`; GPS waits -> `BusyIndicator`.
- [x] List footers (Orders, Leaderboard): `BusyIndicator` past 300 ms, place
      held.
- [x] Optimistic: PrivacyConsentModal closes at once and saves behind; the
      Heroes Wall switches already were (they ignore a second tap while the
      first saves, so a rollback cannot race).
- [x] Pull to refresh spins only for a pull (`usePullToRefresh`): Orders,
      Search, Loyalty, Favorites, Home, DriverEarnings, DriverOrdersList.
- [x] Cold start: Android launch screen held until the first screen draws
      (core-splashscreen 1.2.0, `LaunchScreenModule`); `LaunchView` instead of
      the RootNavigator spinner; ProtectedRoute never swaps a signed-in screen
      for a spinner.
- [x] The rule: `.claude/rules/performance.md` "No visible wait"; the check:
      `design-system/__tests__/spinnerAllowlist.test.ts`.
- [x] Device pass (owner build): cold launch x10 with no tombstone, the icon
      giving way straight to the first screen; Settings, consent sheets, pull to
      refresh on Orders. - moved to docs/owner-checklist.md (2026-12-07)

## Decisions

- 2026-11-01: the reveal is a hook spread on each skeleton's own root
  (`useSkeletonReveal`), not a wrapper view: a full-screen skeleton keeps its
  flex, and the hidden state is opacity 0 so the place is held and nothing moves
  when the data lands. Checkout's close button stays outside it, usable at once.
  Rejected: an opacity delay inside `useShimmerAnimation` (not every skeleton
  draws through it, and `ShimmerBlock` paints its base colour without the
  animated value).
- 2026-11-01: style snapshots for the Orders and Checkout loading states now
  record the opacity 0 of the first frame; the reveal itself is asserted in
  `useShowAfterDelay.test.ts`, `CheckoutScreen.designC.test.tsx` and the
  Settings tests.
- 2026-11-01: the Render free-plan item is withdrawn. The owner runs a cron that
  pings the API every 14 minutes, so it never sleeps; a slow first request is
  not a cold start and is not to be blamed on one.
- 2026-11-01: `usePullToRefresh` owns the RefreshControl state everywhere. React
  Query's `isRefetching` is true on every focus refetch, poll and invalidation,
  so five screens spun the pull wheel when nobody pulled; three others
  hand-rolled the right state, each differently. Rejected: binding to
  `isRefetching && !isFetchingNextPage` (still true on focus).
- 2026-11-01: a new spinner is caught by a test, not a reminder: the allowlist
  pins each file and its count. Kept on purpose: after-tap feedback on money,
  stock, order and code actions, and GPS waits.
- 2026-11-01: `SkeletonRows` takes `label`, not `accessibilityLabel`: the a11y
  lint rule reads that prop name on any element and cannot see that the
  component adds the hint itself. It is imported from its own folder, not the
  molecules barrel, which pulls Redux into every consumer (performance rule 5).
- 2026-11-01: the leaderboard consent closes before the PATCH returns. On a
  failed save the cache rolls back and a toast says so; the consent stays unset
  on the server, so the next leaderboard visit asks again. That is the recovery,
  not a retry loop.

- 2026-11-01: LaunchView copies the Android splash instead of drawing its own
  mark. The first version drew the white `leaf-logo.svg` on cream (invisible);
  the green SVG was visible but still not the splash (48 px leaf, no circle), so
  the handover showed. The SVG cannot be made exact: its leaf is 1.61 wide to 1
  tall, the launcher's 1.54. So the launcher's foreground layer is bundled byte
  for byte as `launch-mark*.png` (all five densities) on a 192 dp `primary[500]`
  circle, drawn at 288 dp like `Theme.SplashScreen`. Rejected: a native image
  reference (Android only; RN does not resolve mipmaps), and resizing the SVG to
  fit (close, never equal). DESIGN.md §19-E49.
- 2026-11-02: reversed the entry above. The launch screen shows nothing but the
  app background (owner, DESIGN.md §19-E50): no launcher icon on the Android
  launch frame and nothing in LaunchView, so nothing copies the icon any more.
  Why: on Android 11 the splash drew the icon about 1.45 times larger than
  Android 12, the leaf ran off its circle, and the bundled 216 px picture was
  stretched about 4 times (owner's OPPO screenshot). `launch-mark*.png` and its
  parity test are gone. Rejected on the device the same day: a "Teal field"
  intro (the leaf drawing itself, then the name) on every start, and the intro
  films. The owner wants a standard start: straight to onboarding on a first
  launch, otherwise Home.
- 2026-11-01: `leaf-logo.svg` is `green-logo.svg` in white: its centre leaf
  moved up one unit to match. `logoParity.test.ts` fails if they differ in
  anything but the paint colour. The round launcher icon (`ic_launcher_round`,
  still the React Native template robot) is left as is on the owner's word.
- 2026-11-06: the four review lenses ran on `9aff6e20` and `75563242`, and their
  findings are fixed in one wave. The list and the reasons are in
  `notification-engine-favourite-back.md` Decisions, 2026-11-06. Two decisions
  above changed. Optimistic writes are now guarded against sign-out and against
  a later answer, and Settings asks for Android's permission at once. The
  allowlist also counts `loading` props. Code and review are complete; the
  device pass below is still open.

## Open questions

- Resolved 2026-11-01: `OrderHistoryScreen` removed (34432f03).
- Non-blocking: iOS has no native launch-screen hold (native iOS work needs
  explicit confirmation and macOS); `LaunchView` covers the gap there. Its
  `LaunchScreen.storyboard` is still the template ("FoodWasteApp", "Powered by
  React Native" on white), so iOS shows that before LaunchView.

## Closed (2026-12-06 audit)

Code in master. The cold-launch device pass is an owner step. What is left is in
`open-work-2026-11-12.md` (owner steps and code items), not here.
