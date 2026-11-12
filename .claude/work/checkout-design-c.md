---
status: done
scope: mobile
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm --filter @foodwaste/mobile check:release-bundle
---

## Intent

Rebuild the mobile `CheckoutScreen` as design C "alive", the owner's pick
(2026-10-28) from five concepts and a side-by-side: the offer details sheet
continued into checkout, with full-colour sticker art in the Home rail's style
on the choice tiles and the hero, and motion that answers the user's own taps.
The screen must finally show what is being bought (shop, bag, quantity, pickup
time), keep the confirm button and its total always visible, and say who is
paid.

## Constraints

- DESIGN.md first (§20): §19-E34 widened to the checkout art, new §19-E44 for
  the screen, §3.1 display-face use, §16 checkout rule, §22 change log.
- Every behaviour stays: phone check on mount and the verification modal, the
  server-clock expiry check and pickupDate, the 2 s press guard, the online
  payment flag walk-back, Konnect sheet and its reset to OrderDetails, success
  modal and its reset, GPS pin via `getCurrentPositionOnce`, debounced reverse
  geocode, fee from `calculateDeliveryFee`, lines from `computeCheckoutPricing`,
  analytics `checkout_started` / `order_placed`, query invalidation.
- Motion: React Native `Animated` only (no new dependency, owner: "if motion
  adds size, don't"), `transform` / `opacity`, native driver, nothing loops,
  prices never animate, reduced motion turns it off. Haptics through the
  existing `utils/haptics`.
- Sticker art: new in-house SVGs, no download. Tile tints from existing 50-step
  tokens; no new colour token.
- en / fr / ar for every new key; RTL mirrors the arrow and the scooter; digit
  runs stay LTR.

## Tasks & Acceptance

- [x] Spec file
- [x] DESIGN.md §19-E34 revision, §19-E44, §3.1, §16, §22
- [x] Seven sticker SVGs in `assets/images/checkout` + `CheckoutArt`
- [x] Screen rebuilt: hero (bag drops in once), sheet (eyebrow, Fraunces store
      name, slot and bag line, price and save pill), pickup / delivery tiles,
      shop address or delivery map under them, payment rows that name who is
      paid, receipt, footer CTA with the total and the error above it
- [x] Fee shows "Calculating…" (and the CTA waits) until the distance exists
- [x] Navigator header hidden for Checkout (and OfferDetails); close button in
      the hero and on the skeleton
- [x] Skeleton matches the new layout
- [x] Keys: new ones in en / fr / ar; keys only the old screen used deleted
- [x] Tests: the matrix baselines re-recorded with their state gates; new
      behaviour tests (what is shown, who is paid, fee while locating, error
      placement, close, tiles, haptic on change only, reduced motion)
- [x] Four review lenses; findings fixed in one wave
- [x] Gate green

## Decisions

- 2026-10-28 Owner: concept C (sheet like the offer page) with sticker art and
  motion ("build C in the app with the new design update"). Motion only if it
  adds no size: React Native's `Animated` and the already-installed haptics add
  no dependency, so it stays.
- 2026-10-28 Sticker tiles use `accent[50]` (shop, pin), `warning[50]` (scooter,
  clock), `success[50]` (cash) and `primary[50]` (card): existing tokens, so
  §19-E34's own sampled tints stay for categories only.
- 2026-10-28 Light only, like offer details (§19-E43): fixed light tokens, not
  the theme. Production is light-only (§19-E27).

- 2026-10-28 Review wave (lenses 1-4). Fixed:
  - The fee is quoted only once the distance exists. One function,
    `quoteDeliveryFee`, now serves the screen and `checkoutDeliveryFee.test.ts`;
    the test used to check its own copy of the old formula.
  - A pin set with a shop that has no coordinates had shown "0.00 TND" and let
    the order through.
  - The hero now sits below the status bar inset.
  - The skeleton gets the close button and the real line heights.
  - A payment row nobody tapped never pops.
  - An entrance shown in place under reduced motion is not replayed.
  - The map's hint and address rise with the location, not with the mode.
  - The pin's tip, not its box, marks the map centre.
  - The not-found title has a fixed colour.
  - OfferDetails' navigator header is hidden. It drew a second bar above the
    photo (the old open question, confirmed from the code).
  - DESIGN.md claims corrected: art scope, highlight, motion, reduced motion,
    and §19-E25.
- 2026-10-28 Owner: checkout stays light only and its five light-equals-dark
  baselines are exempt in `darkModeCoverage.test.ts`, with the reason, rather
  than making it theme-aware now. Rejected: theme-aware checkout, which would
  sit dark after a light offer details, neither verified on a device. Both
  screens get one dark pass together. The exemption test now fails on a stale
  entry instead of asserting an empty list.
- 2026-10-28 Kept, not changed: the close button scrolls with the hero, as on
  offer details (owner-approved pattern). Android back and the modal swipe still
  leave.

## Open questions

- Resolved 2026-10-28: `darkModeCoverage.test.ts` failed on five checkout
  baselines, identical in light and dark (fixed light tokens). Owner chose to
  exempt them (see Decisions).
- Non-blocking, found by the review. These predate design C and were not
  started:
  - Android back or iOS swipe during `isCreatingOrder` leaves the screen when
    the phone is unverified, because no success modal covers it. The order's
    `onSuccess` then runs on an unmounted screen, so no Konnect sheet opens.
  - Location stays at "Getting your location" forever when it is denied, blocked
    or timed out. It always does on iOS, because the request asks for an Android
    permission. The map is drawn only once a pin exists, so no pin can be placed
    by hand.
  - A network failure loading the offer reads "Offer not found", with no retry.
  - The geocode is not cancelled. A slow earlier answer can overwrite a newer
    one, and a confirm between the pan and the answer sends the old address.
  - `orderError ?? validationError`: a stale server error hides a new validation
    message.
  - No pickup slot sends an invented 14:00-16:00, and a blank time is sent as
    "".
  - `isPickupTomorrow` says "Today" for a pickup two or more days ahead. Offer
    details reads the date from the phone's clock, checkout from the server's.
  - The matrix cases "a distant establishment" and "no stored user location"
    move `useLocation`, which checkout never reads, so they pass trivially.
- Resolved 2026-10-28 in `checkout-resilience.md`: leaving during placing, the
  location that waited forever (and always did on iOS), the network failure that
  read "Offer not found", and the uncancelled geocode (a late answer is dropped,
  and the address clears when the point moves). The other items in the list
  above remain open.
- Resolved 2026-10-28: OfferDetails' second header (see Decisions). Still not
  seen on a device (none connected).

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
