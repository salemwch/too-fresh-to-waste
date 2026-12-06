---
status: done
scope: web
gate:
  pnpm --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test
  && pnpm --filter @foodwaste/web check:design && pnpm --filter @foodwaste/web
  build && pnpm knip:strict
---

## Intent

The merchant makes a Surprise Bag (New and Edit) and a manual offer in one big
window with the fewest moves, and never scrolls sideways (owner, 2026-12-06,
concept F). On a laptop (1280 x 650 and up) the whole form fits without
scrolling; smaller screens stack columns and scroll down only.

## Constraints

- Visual spec: concept F in the preview page approved by the owner
  (`offer-form-preview/index.html`, session scratchpad ef99aa1c; screenshot
  `F-ar.png` beside it). Three columns: the offer card is the photo field (tap
  its picture), name and text under it; price; week and times.
- Price block, both forms: original value, discount chips -40..-90%
  (`OFFER_DISCOUNT_PERCENT`), "Customer pays X, they save Y" computed, the value
  promise. The bag form today has two price fields; it moves to this.
- Week (bag form): one − n + stepper (− at the start, + at the end, mirrored in
  Arabic) sets every selling day; 7 day toggles; "A different number per day"
  opens 7 small steppers in place. No `type="number"` spin arrows.
- Same window for New and Edit; same loading skeleton layout.
- DESIGN.md first (§20): the window, the stepper, the price block. Tokens only,
  no raw hex, no invented values.
- en / fr / ar together; RTL checked. Existing behaviour (validation, publish /
  draft, photo upload, automatic switch, server contracts) unchanged.

## Tasks & Acceptance

- [x] DESIGN.md: window, quantity stepper, price block rules (+ §22 row)
- [x] bag form in window F: price chips + customer pays; week stepper + day
      toggles + per-day mode; New and Edit the same; skeleton
- [x] manual offer in window F with the same price block; its own fields kept
- [x] tests: price arithmetic and rounding, stepper bounds (0 and max), per-day
      mode keeps values, Edit loads a saved plan (same price round-trips to the
      same discount or keeps the stored price), RTL
- [x] no sideways scroll at 390 / 768 / 1024 px; no scroll at 1280 x 650 in en /
      fr / ar (Playwright, measured)
- [x] gates green

## Decisions

- 2026-12-06 Owner picked F; no sideways scroll ever; fewest moves.
- 2026-12-06 Owner, same PR: the subscription total is rounded to the nearest
  100 millimes, half up (23.700 / 283.200 / 35.600 / 426.000); the HT stays
  19.900 / 238.000 / 29.900 / 358.000 and the VAT is the rest - rejected: HT
  worked back from the round total (exact 19% VAT, but HT no longer the owner's
  figure). `withSubscriptionVat` in `packages/shared`; spec red first (14),
  three hand mutants killed. A payment started at the old amount still grants
  (the webhook checks `pendingAmountMillimes`).
- 2026-12-06 Window F built: `offer-window/` holds what both forms share
  (`OfferWindow` on the Radix dialog, `PriceBlock`, `QuantityStepper`,
  `offer-price.ts` `customerPays`/`chipOf`, `quantity.ts` `stepQuantity`); the
  card is `OfferCardField` in `photo-field.tsx` over
  `OfferThumbnail size='card'` (full cover: icon, shop name, type label). The
  manual offer moved from its own portal, scroll lock and Esc handling to the
  same dialog - rejected: keeping the portal (two windows that behave
  differently).
- 2026-12-06 Bag price: the API pair stays; the chip is derived on load
  (`chipOf`, compared to the millime). A pair no chip gives (20 -> 7.5) keeps
  the stored price exactly, no chip pressed, a "kept (63% off)" note, until a
  chip is picked - rejected: snapping to the nearest chip (silently changes a
  price). A new bag opens with no chip - rejected: a default 60% (a price the
  merchant never chose).
- 2026-12-06 Week: bounds 1..`MAX_DAY_QUANTITY` (1000) as the validation; the
  same-for-all value writes enabled days only; a day switched on in "same" mode
  takes the shared number, in per-day mode its own; a saved week with different
  numbers opens per day. Per-day is a list (two columns from `xl`, short day
  names, full names for screen readers) - rejected: seven steppers in the chip
  row (no room at 1280).
- 2026-12-06 The form reads the shop with `useBagShop()` itself - rejected: a
  `shop` prop (the suggestion card also opens the form). `bag-listings-section`
  and `offers-page` unchanged (the panel keeps `open` / `onClose`).
- 2026-12-06 Fit at 1280 x 650: card column `minmax(0,16rem)`, body `py-sm`, the
  discount range line dropped (the chips are the range). Measured on a
  production build through a temporary visual-harness page (removed after): 0
  sideways overflow in 60 runs (3 locales x 4 forms x
  390/768/1024/1280/1280x650); body 459/459 (bag), 486/486 (manual offer, no
  slack) at 1280 x 650 in en, fr, ar. Arabic: minus at the right of plus (e.g.
  203 vs 111 px).
- 2026-12-06 i18n: shared `dashboard.offerWindow` (discount, chip, customerPays,
  saves); removed `surpriseBag.discount/customerPays/customerSaves` and
  `bagListings.form.discountedPrice/priceHint/weekHint` (no reader left).

- 2026-12-06 Review fixes: (1) Arabic "الخميس" was clipped (per-day at 1280,
  chips below 1280); room made instead of shorter names - per-day row and label
  `gap-xs`, columns `gap-x-sm`, chips `gap-xxs` with no side padding. Measured
  on a production build (harness recreated, then removed): 84 runs (3 locales x
  4 forms x 390/768/1024/1280/1440/1920 + 1280x650), 0 day labels clipped
  (scrollWidth <= clientWidth), 0 sideways overflow; at 1280x650 bag 459
  (ar 460) and manual offer 486 content in a 486 body, no scroll. (2) Typed text
  (card name and shop name, name and text boxes of both forms) gets `dir="auto"`
  through `typedDir`, only once there is text - rejected: a bare `dir="auto"`
  (an empty Arabic box resolves to left-to-right, measured).

## Open questions

- Resolved: a saved bag whose discounted price is not one of the chip
  percentages keeps its stored price (see Decisions).

## Closed (2026-12-06)

- The "other item" name box in `OfferItemPicker` takes `typedDir` too, like the
  name and description boxes; `offer-item-picker-direction.test.tsx` (a mutant
  dropping the attribute fails it). Web gate green after the helper's last run;
  the picker change ran its related suites (14, 260 tests), eslint and tsc.
- Known, not a defect: the manual offer fits 1280 x 650 with 0 px to spare, so a
  new line in that form makes its body scroll (a scroll down, never sideways).
