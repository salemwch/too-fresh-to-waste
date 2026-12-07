---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/web
  type-check && pnpm --filter @foodwaste/web check:design && pnpm --filter
  @foodwaste/web test
---

## Intent

The admin dashboard's impact card read the same three bags as 15.8 kg of CO₂
while Analytics read 15.75 (backend) or 16 (web), and the card had no detail.
Make every impact figure come from one derivation and one display rule, and
rebuild the card as concept A ("Impact ledger", owner pick 2026-11-07).

## Constraints

- ADEME factors stay in `BAG_IMPACT`; nothing restates them.
- Only fulfilled orders count (`FULFILLED_STATUSES`).
- DESIGN.md tokens only; sustainability is the brand teal, not `success` green.
- en / fr / ar in one commit; Arabic plurals.

## Tasks & Acceptance

- [x] `bagImpact(bags)` in `analytics/utils`: one rounding per figure, NaN /
      negative / Infinity read as zero bags (unit spec, mutation-checked)
- [x] Admin analytics and the merchant sustainability report both derive from
      it; admin also sends `carKmEquivalent`, `treeYearsEquivalent`,
      `personDaysOfMeals` (DTO + interface + openapi regenerated)
- [x] Real-MongoDB parity spec: admin = merchant = `bagImpact(n)`, platform bags
      = sum of merchants, nothing fulfilled = full zero object (red on the old
      2-decimal rounding)
- [x] Web `WasteReductionMetrics` is the generated type, not a hand mirror
- [x] `formatImpact` / `fmt.impact`: one precision per figure (unit tests)
- [x] Card rebuilt as concept A: hero kg + bags, four tiles with equivalences,
      what customers paid, period pill, skeleton, empty state
- [x] Card sits inside the metrics branch, so a failed load shows only the error
      state; "See Analytics" only for a role allowed to open it
- [x] Analytics reads through `fmt.impact`, units translated, water KPI added
- [x] Web parity test: card and the real Analytics page from one body, in en /
      fr / ar, every figure equal (red when Analytics rounds CO₂ again)
- [x] Owner: look at the card in en / fr / ar, light and dark, at 360 px - moved
      to docs/owner-checklist.md (2026-12-07)

## Decisions

- 2026-11-07: the backend sends the equivalences (car-km, tree-years,
  person-days) instead of the web computing them, so no factor exists in two
  places. Rejected: a shared factor table in `packages/shared` (two runtimes
  would still each round).
- 2026-11-07: dark mode uses `text-primary` (the theme variable) rather than
  `brand-green`, which fails on the dark ground (2.08). The concept's green
  labels are teal here.
- 2026-11-07: the period pill shows the period's name only; the concept's date
  range is not sent by the API and was left out rather than computed on the
  client.
- 2026-11-07: the card marks its figures stale on a failed refresh with the KPI
  cards' `StaleLine`, moved to its own module so both import it. Closes the
  first open question.
- 2026-11-07 (reverses the "on purpose" note below it): `/public/impact` and the
  hero wall now send `bagImpact` figures (CO₂ to one decimal) instead of
  restating the factors with whole-number rounding, and the marketing pages read
  them through `fmt.impact`. A hero's 3 bags read 15.8 kg, as on the admin card.
  Rejected: keeping whole numbers for marketing, which leaves two formulas and
  two roundings for one figure.
- 2026-11-07: minimatch GHSA-g3hv-75wg-m249 accepted with reasons in
  `docs/decisions/dependency-history.md` (no fix inside any major in use).
- 2026-11-07 (corrects the dark-mode decision above): 2.08 is `#017C6E` on the
  marketing teal ground; on the dashboard's dark card it measures 3.59, still
  below AA text. Owner asked for the concept's green: tile labels, the bag count
  and the Analytics link are now `text-brand-green dark:text-primary`, recorded
  as a system rule in DESIGN.md §2.6.

## Open questions

- None open. (Was: the card had no stale marker; the public hero wall and public
  stats rounded CO₂ to whole numbers. Both resolved above.)

## Closed (2026-12-06 audit)

Code in master: `analytics/utils/bag-impact.util.ts` (`BAG_IMPACT`). Looking at
the card in en / fr / ar is an owner step. What is left is in
`open-work-2026-11-12.md` (owner steps and code items), not here.
