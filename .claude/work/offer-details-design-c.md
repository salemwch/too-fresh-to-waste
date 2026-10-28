---
status: done
scope: mobile
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/mobile check:release-bundle
---

## Intent

Rebuild the mobile `OfferDetailsScreen` as design C, the owner's pick from five
concepts (2026-10-27, reference image): photo hero under a white sheet, store
name and price in a serif display face, three fact cards, and the quantity
stepper and reserve button together in the footer. The review line carries the
categories on the same line (owner request).

## Constraints

- DESIGN.md first (§20): Fraunces as the mobile display face (§3.1), the screen
  as §19-E43, `brand-green` added to the mobile palette, §22 change log.
- Every existing behaviour stays: favourite toggle, open in maps, "What you need
  to know" accordion, review summary, allergens accordion, slot limit line,
  `canReserve` / not-started / sold-out footer states, checkout navigation with
  the quantity, `trackOfferViewed`, loading skeleton and error state.
- en / fr / ar for every new key; RTL mirrors back/forward/arrow icons; digits
  lines stay LTR.
- No raw hex in the screen: tokens only (brand green from `colorTokens.base`,
  the rating star from `colorTokens.harmonious.amber`).

## Tasks & Acceptance

- [x] Spec file
- [x] DESIGN.md §3.1, §19-E43, §22 - the decisions below are written there
      before the code
- [x] Fraunces static TTFs (9pt SemiBold + Bold, OFL) in
      `android/app/src/main/assets/fonts`, OFL.txt beside them - needs the
      owner's download approval
- [x] `fontFamily.display` / `displayStrong` tokens; Arabic falls back to the
      primary family
- [x] `base.brandGreen[500]` = `#017C6E` in the mobile palette
- [x] Screen rebuilt (hero 290, sheet radius 3xl overlapping 42, eyebrow + bags
      left chip, logo 56, name 24 serif, meta line, three fact cards, price 32
      serif + save pill, accordions, location row, footer stepper + CTA + terms)
- [x] Reserve bottom sheet removed: its stepper and terms move to the footer,
      the CTA goes straight to Checkout with the quantity
- [x] Tests: footer states (reserve / opens at / sold out), stepper bounds,
      total, save percent (none when no saving), distance card with and without
      a location, meta line with and without a rating, checkout navigation
- [x] Gate green; adversarial review lenses; iOS font registration recorded as
      an open item (needs a Mac)

## Decisions

- 2026-10-28 Owner: bundle Fraunces (display face for the store name, price and
  main button; Arabic falls back). Fact cards at 12px with shorter copy (no 10px
  exception). Save pill green `#017C6E` with white text (5.11:1), not gold.
- 2026-10-28 Font files: the static `Fraunces9pt-*` instances from
  undercasetype/Fraunces at commit 7ccdec31. The concept used Google Fonts with
  `opsz` auto, i.e. optical size 18-32 at these sizes, which sits much closer to
  the 9pt instance than to 72pt. Static rather than the variable font: React
  Native on Android cannot set the `opsz` / `wght` axes of a variable font.
- 2026-10-28 Data mapping (the concept's copy was mock):
  - Eyebrow: the offer type label. Chip: `offers.bagsLeft`.
  - Meta line: star + rating + "(N reviews)" when the establishment has a
    rating, then "·" and the offer's categories. No rating: categories only.
  - Card 1: "Pickup today" / "Pickup tomorrow" + the first pickup slot.
  - Card 2: distance from the user's chosen location (`haversineKm`) over the
    city. No location or no coordinates: the city alone.
  - Card 3: the establishment type label only (Bakery, Pastry...), via the
    category label map the search and leaderboard already use. Unknown type:
    "Other".
  - Save pill: the rounded discount percent; hidden when there is no saving.
  - Stepper bound: `availableQuantity`, as the sheet had.
- 2026-10-28 "What you need to know" starts closed, as in design C (it was
  open). The description is one tap away and the price and footer sit higher.
- 2026-10-28 Save pill reads the server's `pricing.discountPercentage`, the
  figure the offer cards show (the offer schema holds it equal to the rounded
  saving); it computes the saving only when a payload lacks the field.
- 2026-10-28 The token-to-asset chain (a `fontFamily` naming a file in
  `assets/fonts`) had no check: a wrong name falls back to Roboto silently.
  `OfferDetailsScreen.designC.test.tsx` now fails when the Android display token
  names a file that is not there.

- 2026-10-28 Review (four lenses, one fix wave): quantity state follows the bags
  left after a refetch; no bags-left chip beside a sold out footer; prices
  checked before the server discount, and the fallback uses the schema's own
  expression; blank store name falls back; a store name in Arabic script takes
  the primary family in any language; the hero has a tint behind a missing
  photo; no empty fact row; a slot without times drops its card; a failed
  background refetch keeps the offer on screen; the map row shows for any
  address (street and city, else the formatted address, else the store name);
  the opening time is formatted inside a try (falls back to sold out) with
  `hourCycle: h23`. Seven keys the old screen alone used are deleted
  (`common.remaining/today/tomorrow`,
  `offers.pickUp/pickupTime/reserveNow/selectQuantity`). Raw colour budget
  lowered to 285.

## Open questions

- Non-blocking: iOS registers no bundled font today (Bebas Neue included, no
  `UIAppFonts`), so iOS shows the system face for both. Fixing it needs a Mac.
- Non-blocking, as before the redesign (found by the review, out of scope): the
  footer does not re-render when the clock passes `availableFrom` /
  `availableUntil` while the screen is open; "Opens at 17:00" carries no day for
  a later start; draft, expired, cancelled and suspended all read "Sold out"; a
  full first pickup slot is not checked before checkout (the server refuses it);
  the Checkout tests do not assert the quantity they receive;
  `SkeletonOfferDetails` still has the old layout.
