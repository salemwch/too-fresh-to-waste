---
status: in-progress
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
- [ ] Section spinners -> skeletons revealed past 300 ms, consumer screens
      first: Search map overlay and results dropdown, PlaceOffersBottomSheet,
      FilterBottomSheet, OrderSuccessModal, NeighborhoodSection,
      DiscountClaimModal (fetch), ReferralBottomSheet, ReportProblemScreen.
- [ ] Driver screens (DriverActiveOrder, DriverEarnings, DriverOrderDetail,
      DriverOrdersList): same.
- [ ] List footers (Orders history, Leaderboard): inline spinner only past 300
      ms.
- [ ] Optimistic candidates, same pattern as the favourite-back consent: the
      leaderboard real-name consent (PrivacyConsentModal), the Heroes Wall
      switches (HeroWallSettings).
- [ ] Not mobile code, owner decision: the API runs on Render's free plan, which
      sleeps after 15 min idle and takes about a minute to wake; every first
      request after a quiet spell waits that long.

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

## Open questions

- Non-blocking: Render plan (above) is the owner's call.
