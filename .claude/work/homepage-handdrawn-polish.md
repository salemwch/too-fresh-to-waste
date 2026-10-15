---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/web test:ci && pnpm --filter @foodwaste/backend
  check:ts && pnpm --filter @foodwaste/backend test:unit
---

## Intent

Owner-requested hand-made polish across the marketing site, and a homepage
"three steps" section that no longer scrolls sideways. The owner picked from
drawn concepts: tickets (concept B) for "Trois étapes", the community jar
(concept B) for "Points et prix", which moves out of the steps track into its
own section underneath. Every claim the touches make must be true.

## Constraints

- DESIGN.md §13.14 limits (one gesture per section, three marks per page) are
  exceeded only where the owner asked; each one is recorded in §19-E37.
- Merchants pay a subscription; what they never pay is commission (owner,
  2026-10-15). No note may read as "free" for merchants.
- The jar shows real season progress or no figure at all; never invented.
- §8.1 motion caps (750ms), reduced motion, en / fr / ar with RTL.

## Tasks & Acceptance

- [x] Scroll reveal 700ms; a cream circle where the circled word is gold.
- [x] Hero note "L'appli est gratuite !" under the download button (`up` arrow).
- [x] `/dream` rollout: "Bientôt chez vous ?" on the city opening next only.
- [x] `/consumer`: circle on "-70%" (the copy has no "-60%").
- [x] `/marketplace-surprise-bag`: "0 dinar de commission" above the closing
      sign-up (not `/partners`, which has no sign-up link).
- [x] `/food-waste-facts`: underline on "40%" (the highlighter is already used
      on the quote, once per page).
- [x] Localized 404 inside the marketing layout, `InkBag`, via `[...rest]`.
- [x] Section 4 as three tickets, no pinned track; notes instead of checks.
- [x] Rewards jar section fed by new `GET /public/season`.
- [x] Store buttons under the "Join local heroes" subtitle; shared
      `StoreButtons` (Section 2 migrated, translated accessible names).
- [x] Blog key figures: `<KeyFigure>` in 14 posts (the how-to has none), mapped
      to the highlighter in `blog/[slug]/_components/mdx-components.tsx`.
- [x] Tests: page-marks, steps-and-rewards, rollout note, handdrawn primitives,
      public-service season (real MongoDB), authorization matrix.
- [x] DESIGN.md §13.14 table, §19-E37, changelog; spacing baseline.

## Decisions

- 2026-10-15: the jar reads `VotingCycle.seasonBagProgress` of the live cycle
  through a new public endpoint rather than `/public/impact` bagsRescued, which
  is all-time and would overfill the jar. Cached wrapped (`{ season }`) because
  `CacheService.get` treats a stored null as a miss.
- 2026-10-15: the 404 lives in the `(marketing)` group so it gets the header,
  footer and launch modal; `translated-routes.test.ts` skips catch-alls.
- 2026-10-15: ticket step numbers are teal, not the concept's gold (2.2 on the
  ticket cream fails even for large text).

- 2026-10-15 (follow-up, owner report): every anonymous visitor was sent from
  the homepage to /login. The session check (GET /auth/me) got 401, the refresh
  400 REFRESH_TOKEN_MISSING, and `performRefreshOnce` replaced the page with
  /login (since 9d4d4883). The network layer no longer navigates:
  `endSession(reason)` clears the store and AuthGuard owns the redirect on
  protected pages.
- 2026-10-15 (follow-up): both open questions below are resolved. Section 5 and
  the marquee moved from styled-jsx to CSS modules, and a lint rule now refuses
  `<style jsx>`. The locale layout no longer defaults a canonical, hreflang or
  index/follow, so a 404 carries only noindex; all 86 sitemap URLs were checked
  to carry their own self-canonical.
- 2026-10-15 (follow-up): the tickets are one size whatever their copy, the
  pickup ticket shows the shop's code being typed in (the consumer never holds
  it), and the Section 4 wave is back over Section 3's bag (z-index dropped in
  the rewrite).

## Open questions

(Both resolved 2026-10-15, see Decisions.)

- Non-blocking: Section 5 still renders styled-jsx classes that mismatch on
  hydration (pre-existing; the same defect Section 4 had before its CSS module).
- Non-blocking: a 404 inside the locale layout inherits its head (canonical and
  hreflang to the homepage, `index, follow` beside Next.js's `noindex`). A page
  that calls `notFound()` contributes no metadata (verified 2026-10-15), and the
  status is 404, so nothing is indexed. Pre-existing for blog and city 404s. A
  real fix means the layout not defaulting a canonical.
