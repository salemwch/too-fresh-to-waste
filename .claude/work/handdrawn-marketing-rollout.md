---
status: done
scope: web
gate:
  pnpm --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test
  && pnpm --filter @foodwaste/web check:design && pnpm --filter @foodwaste/web
  test:visual
---

## Intent

Roll the homepage's hand-drawn marks (`handdrawn-landing.md`, DESIGN.md §13.14)
out to the other marketing pages, as the owner planned from the start: "first
page … then we will do for the others". The owner signed off the homepage look
on 2026-10-15 ("i like the hand made ui go ahead").

## Constraints

- DESIGN.md §13.14 "Beyond the homepage": at most three marks per page, on the
  hero and at most two argument-carrying sections. No marks on photos or task
  UI. Hero marks `load`, delayed past the heading's own entrance; everything
  else `static`.
- Same primitives and colour rules as the homepage. The highlighter now sets its
  word in `primary-500` (structural, tested).
- Never tag a key that something else reads with a plain `t()`. Checked per key,
  including the page's own `generateMetadata`.
- Copy that is not in `messages/*.json` (the city data module, the blog's inline
  `UI` object) is marked in the component, not by tags, and gets its own test.

## Plan (from four read-only surveys, 2026-10-15)

| Page                                  | Hero                     | Section marks                                       |
| ------------------------------------- | ------------------------ | --------------------------------------------------- |
| consumer                              | circle gold "Lower"      | underline gold "full price"; highlight "real."      |
| companies                             | circle green "lunch"     | underline green "One"; highlight "Happy"            |
| esg                                   | circle gold "entry."     | highlight "Now."; underline green "customers."      |
| partners                              | underline green "sales"  | highlight "margin"                                  |
| marketplace-surprise-bag              | underline gold "Profit"  | underline green "treasure."; circle gold "revenue." |
| how-to-collect                        | circle gold "Collect"    | underline gold "rescue"                             |
| food-waste-facts                      | circle green "throw"     | highlight "emitter"                                 |
| humanity-mission                      | none (text over a photo) | circle green "Dinar"; underline gold "Tunisian"     |
| mission-driven                        | circle gold "war"        | highlight "proof."; underline green "line."         |
| dream                                 | circle gold "never"      | underline gold "behind."                            |
| careers                               | circle gold "movement."  | underline green "one."                              |
| parcless-bag                          | circle gold "second"     | none (its own pinned palette, §19-E33)              |
| locations/[city]                      | circle gold on the city  | none                                                |
| blog / blog/[slug]                    | underline green "food"   | post CTA: circle gold "margin."                     |
| contact, coming-soon, locations index | skipped                  | utility page / redirect / navigation index          |

## Tasks & Acceptance

- [x] DESIGN.md §13.14: the three-mark rule, and the highlighter's forced ink
- [x] Each page wired, en / fr / ar, tag-parity sweep green (56 auto-found
      checks)
- [x] Non-message copy (cities, blog) marked in the component via `markWordIn`,
      with `locations-marks.test.tsx` (every city x locale)
- [x] Playwright: every marked route (one test per page), no overflow at 320 /
      375 / 768 / 1280, every mark inside the viewport, no reveal mark left
      unpainted, measured contrast; 81 / 81 in en / fr / ar
- [x] Gates green. food-waste-facts and parcless-bag needed no new baselines
      once the margin was withdrawn. The 4 `home` baselines that changed were
      inspected by eye (the headline back on its original three lines) and
      regenerated. Full suite: 451 passed; the 2 failures are the Arabic `tabs`,
      which fail identically on a clean `master`.
- [x] Adversarial review, four lenses (see Decisions)

## Decisions

- 2026-10-15: **Static below the hero, not a new scroll-driven play mode.** CSS
  `animation-timeline: view()` would draw marks on scroll with no JS, and the
  codebase already uses it for the tags in Section 3. But it scrubs with the
  scroll and undraws on the way back up, and it adds a fourth play mode for an
  effect the static marks already carry. Rejected for now.
- 2026-10-15: **Found while surveying, not fixed here (outside scope):**
  - The careers application form only simulates a submission
    (`careers/page.tsx:273`, "replace with real API call when backend endpoint
    is ready"). Applicants see success and nothing is sent.
  - The city pages render several headings in English in every locale.
  - partners renders "What partners actually get." in English in every locale.

- 2026-10-15: **Adversarial review (four lenses, separate agents) and the first
  full browser run. Applied:**
  - **Marks take no space; the circle's 0.14em margin is withdrawn.** The
    screenshot diffs showed it indenting every line a circled word happened to
    open: "throw" on food-waste-facts at desktop, "second" on parcless-bag on
    phones, and "war" / "THREE" on stacked headings. On the homepage it re-broke
    the headline, putting "profit." on a line of its own. Whether a word opens a
    line depends on wrapping, so a per-call flag could not fix it. The loop's
    sideways overshoot went from 0.22em to 0.12em, which keeps it inside the
    word space. The short-lived `opensLine` option is removed.
  - **The marketplace calculator heading lost its mark.** It introduces task UI,
    which this rollout's own rule excludes.
  - **partners: horizontal overflow at 640-1119px, pre-existing, fixed.** In the
    "Why us" grid, `gap-6xl` across 12 columns made 1,056px of gutter, so the
    page was 1,120px wide. The column gap is now `3xl`, as in the same page's
    hero grid.
  - **`markWordIn` matches whole words only.** It refuses "Tunis" inside
    "Tunisie", "تونس" inside "بتونس", and a name followed by an Arabic
    diacritic.
  - **Tag sweep hardened:**
    - It now finds keys tagged in any locale, not only en.
    - Every swept message goes through the translator in every locale, which
      catches a malformed closing tag.
    - Every circled chunk must be one word, with no edge whitespace.
    - Both cases were mutation-checked.
  - **Playwright PAGES checks:**
    - Assertions are soft, so one bad page no longer hides the rest.
    - The geometry check now requires at least one mark per page.
    - A new contrast test measures each mark's computed ink against the ground
      actually behind it: 3:1 for marks, 4.5:1 for a highlighted word.
  - **Wording fixed where it did not match the code:**
    - The three-mark rule now says the shared "Join local heroes" block is site
      chrome and not counted.
    - "reveal would never paint" now names the conditions it holds under.
    - Hero underlines are `slowest` too.
    - The parcless comment no longer claims `--pb-gold`: the loop uses
      `--secondary`, which only equals it by value.
    - The companies comment no longer claims an exact wait: the CSS delay and
      framer-motion count from different starts.
- 2026-10-15: **Accepted from the review, not changed:**
  - The highlighter's forced `primary-500` makes a two-tone emphasis where a
    heading's em was green (consumer "real.", mission-driven "proof.",
    food-waste-facts "emitter", esg "Now.") or `brand-dark` (companies "Happy").
    That is the rule doing its job: the pink needs that ink.
  - Multi-word marks ("full price", "Un seul") cannot break mid-phrase.
  - Only Playwright, which CI does not run, would catch a page's handler renamed
    against its copy. The pages are server components with `getTranslations`,
    and rendering them in Jest would mean mocking the request config for 14
    routes. Recorded rather than built.
  - Hero `load` delays are not tested against each heading's entrance.

- 2026-10-15: **Pre-existing, now quantified:** before hydration, the homepage
  Section 4 has no styled-jsx styles, so its gold heading (and loop) sit on
  white at 2.42 until the teal ground arrives. The contrast test waits for the
  ground on `/`. The root cause is the styled-jsx defect already recorded in
  `handdrawn-landing.md`.

## Open questions

- Non-blocking: whether the careers form should be hidden or turned into a
  `mailto` until a backend endpoint exists. Owner decision.
