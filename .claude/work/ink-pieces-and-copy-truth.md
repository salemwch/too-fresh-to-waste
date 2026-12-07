---
status: done
scope: web
gate:
  pnpm --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test
  && pnpm --filter @foodwaste/web check:design
---

## Intent

Two owner requests from 2026-10-21. (1) Add a second family of hand-made pieces
to the marketing site, "ink pieces", which carry content rather than emphasis,
so pages already at the three-mark cap (DESIGN.md §13.14) can get warmer without
diluting the marks. (2) Make the public copy tell the truth about how the
product works today, and remove fabricated social proof.

## Constraints

- §13.14's three-mark cap and its rules stay untouched. Ink pieces get their own
  section (§13.16), written before the code (§20).
- Primitives live in `components/handdrawn/`; no page redraws a path.
- Every visible string in en / fr / ar, same commit.
- Ground truth, verified in code on 2026-10-21:
  - Payment: online payment (Konnect) is built but off server-side
    (`FEATURE_ONLINE_PAYMENT`) until the Konnect account exists. Today the
    customer pays at pickup, or on delivery. "Coming soon" is true; "pay online"
    is not.
  - Pickup: the merchant sees the 6-digit code on the dashboard
    (`orders-page.tsx`) and gives it at the counter; the customer types it in
    the app (`ConfirmPickupSection`). No QR code and no scanner exist in either
    app, so "scan" is false.

## Tasks & Acceptance

- [x] DESIGN.md §13.16 Ink pieces + changelog row
- [x] `PenStrike`, `InkIcon`, `InkTick`, `TapedPrint`, `Postmark` primitives,
      covered in `handdrawn/__tests__/ink-pieces.test.tsx` and, as placed, in
      `(marketing)/__tests__/page-marks.test.tsx`
- [x] 1 Strike: /how-to-collect, the offer-details step (10,00 -> 5,00 TND, the
      prices on that step's own screenshot), with a screen-reader label
- [x] 2 Ink icons: /contact, /consumer quick wins, homepage audience split,
      /locations city cards
- [x] 3 Ticks: every /how-to-collect bullet list
- [x] 4 Taped print: /blog featured photo
- [x] 6 Postmark: /contact provider card
- [x] Remove the "Sarah K., Green Grocers Amsterdam" testimonial everywhere
- [x] Fix every payment / pickup conflict the copy sweep finds, all locales
- [x] Copy guard: `src/__tests__/i18n/copy-truth.test.ts` (messages + blog,
      mutation-checked against HEAD)
- [x] Gate green (type-check, 103 suites / 2,788 tests, check:design); four
      review lenses run
- [x] Round 2 (owner request, same day): Google Play URL committed as the
      default, so every Play button links; the App Store popup says "Bientôt sur
      l'App Store" and carries a Play button
- [x] Round 2: copy truths fixed from code facts (discounts 40-90%, 5.25 kg CO2e
      / 2,250 L per bag, no 3 TND floor, no "free" for merchants, prize voted by
      the community, no "thousands of", Parcless figures sourced), legal texts
      rewritten for pay-at-pickup / on delivery and renumbered from 1, SEO
      address = the /contact address, hardcoded English moved to i18n
- [x] Round 2: hand-drawn round 3 (owner picked from a drawn preview, all but
      the "déjà sur Android" note): DESIGN.md §13.16 icon set + §19-E41, tests
      in page-marks
- [x] Copy guard extended: 3 TND floor, smartphone prize, city pages module,
      legal facts and T&C numbering
- [x] Owner looks at the pages on the dev server - moved to
      docs/owner-checklist.md (2026-12-07)
- [x] Visual baselines regenerated with `--update-snapshots=changed` (dev server
      stopped: it shares `.next`). Changed: home, login, parcless-bag in every
      project, plus ar food-waste-facts and ar badge/select/separator, whose
      Latin text moved to the RTL font stack (`font-stacks.ts`)
- [x] Review lenses 1-4 run as separate agents; fixes below (round 3)

## Decisions

- 2026-10-21: owner chose "new family" over raising the mark cap.
- 2026-10-21: owner picked pieces 1, 2, 3, 4, 6. Piece 5 (pen route between
  steps) rejected: steps keep their current numerals and hairlines.
- 2026-10-21: /consumer and /esg keep their four tagged marks (owner).
- 2026-10-21: taped print only on the /blog featured photo. The /how-to-collect
  screens are seven items in one section, which the one-taped-item-per-section
  cap rules out.
- 2026-10-21: the five sign-in panels lost their stats block as well as the
  Amsterdam quote: the figures (revenue, stores, growth) had no source, and
  `merchantSignup.heroDescription` lost its unsourced claim with them.
- 2026-10-21: `marquee.onlinePayment` renamed `payAtPickup`, since the key name
  would otherwise describe the opposite of its text.
- 2026-10-21: `legal` and `dashboard` are excluded from the copy guard. Legal
  text changes only with the owner; the dashboard labels real online orders.
  Recorded in the test.
- 2026-10-21 (review): `howItWorks.steps.reserve.description` ("choose and pay")
  and `parclessBag.howItWorks.steps[2]` ("payment is sent directly") corrected
  in all locales. /contact's 320px horizontal scroll (pre-existing: the email
  widened the grid track) fixed with `grid-cols-1`, `min-w-0` and `break-words`.
  /consumer's dead `group` class removed rather than giving the static ink icons
  a hover scale.
- 2026-10-21 (round 2): `legal` was rewritten after all: the owner asked for the
  payment contradiction to be fixed. It stays out of the generic payment
  patterns (it names online payment as the future option it is) and has its own
  block in copy-truth.test.ts instead. Supersedes the exclusion reason above.
- 2026-10-21 (round 2): `marquee.payAtPickup` renamed `payOnReceipt` and now
  names delivery too: delivery is open to every customer in the code (no
  switch). Answers the first open question below.
- 2026-10-21 (round 2): RevenueCalculator uses the backend's BAG_IMPACT (1.5 kg
  x 3.5 kg CO2e/kg, x 1,500 L/kg), the figures a merchant then sees in the
  dashboard, not the WRAP 2 kg / 300 L it carried.
- 2026-10-21 (round 2): the em dash removed from every blog post (owner rule).
- 2026-10-21 (review): the Arabic postmark ring fills about a third of the ring
  and its last word reads upside down at the bottom, as circular stamp lettering
  does in every script. Left: decoration, and the address is printed beside it.
- 2026-10-21 (round 3, review): offers run 40-90% off (`offer.schema.ts`), so
  every "up to 70%" became "up to 90%" and "half price or less" (false from 40
  to 49% off) became "40 to 90% off", in the messages, blog posts, city pages,
  /locations and seo.config.ts. The "first app in Tunisia" claim left
  seo.config.ts and the fr/ar footer: nothing establishes it. Guarded.
- 2026-10-21 (round 3, review): the calculator footnote no longer says "the same
  figures as your dashboard". Only the Pro impact cards use BAG_IMPACT; the
  analytics page weighs items by category.
- 2026-10-21 (round 3, review): Terms 2.5 no longer limits delivery to "defined
  areas" (the order path has no area gate, only a distance fee) and 2.6 says a
  reservation can be cancelled until one hour before the window opens
  (`CANCELLATION_WINDOW_CLOSED`), not until it ends. The online-paid refund
  sentence left 2.6: the backend refunds every consumer cancel of a paid order,
  which 4.3 ("no refunds for change of mind") contradicts; owner/legal call.
- 2026-10-21 (round 3, review): only the three rewritten legal documents carry
  the new date; the other three keep 15 April 2026.
- 2026-10-21 (round 3, review): the (legal) layout mounts the App Store popup;
  its footer button did nothing there. A generic download CTA opens the popup on
  an iPhone instead of sending it to Google Play (click time, no UA in render).
  A store URL override must be one listing (Play `id` present).
- 2026-10-21 (round 3, review): SoftwareApplication JSON-LD says Android only
  and links the Play listing; Organization JSON-LD gained the street address
  shown on /contact; the city Offer lost its 3 TND `minPrice`.
- 2026-10-21 (owner): "you keep 100% of the price of every bag" is true and
  stays unchanged: the commission is taken as offers, never as money. Lens 3
  flagged it; not a defect.

## Open questions

- Answered (round 2, see Decisions): `marquee.payAtPickup` and the `partners` /
  `partnerKit` steps describe the pickup flow only. Whether delivery wording
  belongs there depends on whether delivery is offered to customers today
  (owner).
- Non-blocking: the copy sweep's owner-decision list (legal texts, Parcless
  stats, discount ranges, CO2 figures, cities, and the rest) is in the
  2026-10-21 session report; none was changed without the owner.
- Blocking for the copy, owner only: which cities are live (the seed has only
  Sousse ACTIVE, the city pages and the /locations heading claim seven); the
  BigBen / L'Opéra founding partners; the careers roles; the social handles
  (`toofreshwaste_tn` in seo.config.ts vs `toofreshtowaste` on Instagram).
- Non-blocking, outside web: mobile `ImpactStatsRow` uses 2.5 kg / 810 L per bag
  against the backend's 5.25 kg / 2,250 L; the backend `SUPPORT_EMAIL` defaults
  to support@foodwaste.com.
- Owner/legal: Terms 4.3 "no refunds for change of mind" against the backend
  refunding every consumer cancel of an online-paid order; latent while online
  payment is off.
- Non-blocking: the no-show consequence left the T&C with the prepayment text;
  the backend still counts `noShowCount`.
- Non-blocking: the slider gold `#FFA000` has no web token (moved to
  `lib/range-fill.ts` unchanged, §19-E11 residue).
