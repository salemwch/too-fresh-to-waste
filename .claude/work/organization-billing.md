---
status: draft
scope: cross-app
gate: pnpm --filter @foodwaste/backend check:all
---

## Intent

A company with several points (an organization) pays one bill that covers every
point, so each point's manager gets that point's plan features. Prices move to
tax-exclusive amounts with Tunisian VAT (TVA 19%) added at checkout, and
organizations get a cheaper yearly price per point. Built on its own branch
after `feat/order-handover-code` merges (owner, 2026-11-05).

## Prices (owner, 2026-11-05)

All amounts are per point, before tax (HT). TVA 19% is added at checkout and
shown separately.

| Plan     | Monthly (everyone) | Yearly, one point | Yearly, organization (2+ points) |
| -------- | ------------------ | ----------------- | -------------------------------- |
| Standard | 19.90              | 12 x 19.90        | 18.00 / month (216.00 / year)    |
| Pro      | 29.90              | 12 x 29.90        | 28.00 / month (336.00 / year)    |

Today (`subscription.service.ts` `PRICES_MILLIMES`): standard 15.500, pro 30.500
a month, yearly 12x, VAT not separated.

## Constraints

- Subscription state stays on each establishment (`subscriptionStatus`,
  `subscriptionTier`, `subscriptionExpiresAt`); the organization owner pays.
- The webhook amount check compares against the price of the pending tier and
  cycle: a payment started before a price change must be checked against the
  amount it was started with (store it at initiate), not the new table.
- Millimes everywhere (`toMillimes`); TTC = HT x 1.19, rounded once, per line.
- Merchant pricing copy: never "free" (`merchant_pricing_copy_rule`).

## Tasks & Acceptance

- [ ] New price table HT + TVA 19%, one shared module read by backend, web
      pricing page and checkout.
- [ ] Organization checkout: one Konnect payment for all chosen points, one
      renewal date; webhook grants every point or none.
- [ ] `ProSubscriptionGuard`: read the caller's establishment (owner with
      several points picks the one in the request), and require a paid,
      unexpired plan, not only `subscriptionTier === 'pro'`.
- [x] Location manager reads their point's plan (read-only, no pay button). -
      done in code (audit 2026-12-07:
      `apps/food-waste-backend/src/subscription/subscription.controller.ts:25-37`
      (status read by MERCHANT and LOCATION_MANAGER, initiate MERCHANT only);
      `apps/web/src/components/dashboard/merchant/trial-status-banner.tsx:24-43`)
- [ ] Invoice / receipt shows HT, TVA 19%, TTC.

## Decisions

- 2026-11-05 (owner): organization billing, price update included, on a new
  branch after the handover-code branch merges.
- 2026-11-05 (owner): the pricing page has two choices. "Business" (one
  establishment) shows Standard and Pro with their yearly prices (owner wrote
  238 and 358). "Enterprise" (2+ points) shows no price: its benefits and a
  "Contact sales" button. The 18 / 28 per point per month are internal, never on
  the website.
- 2026-11-05 (owner): an enterprise gets a professional space with every point's
  sales in detail.
- 2026-11-05 (owner): enterprise billing is yearly on 1 January, charged to the
  owner's card for every point. A point added mid-year works at once and nothing
  stops it; it is charged in arrears on the next 1 January, for the months it
  ran. Example (Pro, HT): 5 points, a 6th added after 6 months; on 1 January the
  bill is 6 x 28 x 12 = 2,016 for the coming year + 6 x 28 = 168 for the added
  point's 6 months = 2,184 HT, + TVA 19%. The invoice lists each line so it
  reads at a glance.
- 2026-11-05 (owner): no real paying users yet, so no old prices to keep: the
  new table applies to everyone at once.
- 2026-11-05 (owner): the Business prices are shown per day, the billed price in
  smaller text right under it, both marked HT. Standard monthly 19.90 / 30 = 663
  millimes ("less than 700 millimes a day"), Pro monthly 29.90 / 30 = 997 ("less
  than 1 dinar a day"); yearly / 365: Standard 238 = 652, Pro 358 = 981. Per-day
  figures computed from the one price table, never typed by hand. Copy ideas:
  "less than a coffee a day", "one saved bag a day pays your plan" (never
  "free").

- 2026-11-05 (owner): enterprise yearly per point is 216 (Standard) and 336
  (Pro), HT.
- 2026-11-05 (owner): ClicToPay is added as a payment provider beside Konnect.
  Saved-card charging on 1 January is required; check both providers' official
  docs for card tokenisation / recurring charges.
- 2026-11-05 (owner): an enterprise's first bill runs from signup to the next 1
  January, by the day: the days left in the signup month (counted against that
  month's real length) plus each whole month after it. Signing up on 1 January
  pays the full year.
- 2026-11-05 (owner): a failed 1 January charge alerts the admin at once. The
  organization keeps working until the end of that month (31 January), then
  stops automatically: no new offers, nothing else, only contacting the Too
  Fresh To Waste team.

- 2026-11-05 (owner, confirmed): Business (one establishment) yearly price on
  the website is 238 (Standard) / 358 (Pro) HT; 216 / 336 is the enterprise
  price per point, never shown on the website.
- 2026-11-05 (owner, confirmed): when an organization stops after a failed 1
  January charge, orders consumers already placed (and paid) are still
  completed; only new activity (offers, new orders) stops.
- 2026-11-17: the price table task is split out to
  `.claude/work/subscription-price-grid.md` (its own PR, live before the first
  trials end). The yearly Business price charged is 238 (Standard) / 358 (Pro)
  HT, as the owner confirmed on 2026-11-17, not 12 x the monthly price the
  Prices table above shows. The merchant plan dialog shows the price per day as
  decided on 2026-11-05. The table task here stays open for the pricing page and
  the organization prices.
- 2026-12-07 - Owner: build organization billing (`close-open-work.md`, Wave 4).
  ClicToPay replaces Konnect (owner 2026-12-02), so "one Konnect payment" in the
  checkout task now reads "one ClicToPay payment". The provider confirmation
  (merchant-initiated charges on a stored card) and the tax numbers for the
  invoice are asked when the work starts.

## Open questions

- Blocking: provider support for saved-card charges (Konnect, ClicToPay). Read
  2026-11-05: Konnect's public init-payment docs
  (docs.konnect.network/docs/en/api-integration/endpoints/initiate-payment) list
  no card token or recurring charge (types `immediate` / `partial` only).
  ClicToPay (SMT) has no public merchant API docs; only unofficial modules. Ask
  both providers' support in writing for merchant-initiated charges on a stored
  card. Until one confirms, the 1 January bill is a payment link (email +
  in-app), with the grace to the end of January.
- Non-blocking: the owner is told of the failed charge too (email + in-app), not
  only the admin.
- Non-blocking: invoice legal fields (matricule fiscal of the platform and of
  the merchant).
