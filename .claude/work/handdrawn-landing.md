---
status: done
scope: web
gate:
  pnpm --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web test
  && pnpm --filter @foodwaste/web check:design && pnpm --filter @foodwaste/web
  test:visual
---

## Intent

Give the homepage a handmade layer, following the owner's reference images: a
loose circle around a word, a marker underline, a pink highlighter swipe, spark
bursts and pen arrows. Homepage only. If it works there, it rolls out to the
other marketing pages. Each mark sits on the one word a section's message hangs
on, so it works as emphasis rather than ornament.

## Constraints

- Approach A (owner decision 2026-10-14): hand-authored SVG primitives in
  `apps/web/src/components/handdrawn/`. No dependency, server-rendered, no new
  client component or observer.
- Colours (owner decision 2026-10-14): gold (`text-secondary`) on the dark teal
  ground, `text-brand-green` on cream, and one pink highlighter (`accent-300`,
  the token whose role is already "Highlight"). Pink is never a stroke, a text
  colour or a fill anywhere else.
- Handwriting (owner decision 2026-10-14): marks and short notes only. Headlines
  stay in Comfortaa / Quicksand. `font-annotation` stays restricted to notes
  (DESIGN.md §3.1).
- DESIGN.md is updated first (§20): §13.14 for the family, plus amendments to
  §2.2, §3.4, §8.3 and §13.13.
- Every mark is `aria-hidden`, takes no pointer events and cannot be selected.
  Word marks take no space except the circle's 0.14em (see Decisions), and every
  mark renders drawn when JS is off or reduced motion is set.

## Content audit (2026-10-14)

Each target word was checked against its sentence in all three locales.

| Key                   | en           | fr        | ar                                             |
| --------------------- | ------------ | --------- | ---------------------------------------------- |
| `hero.headline`       | profit       | bénéfice  | ربح (unchanged)                                |
| `audienceSplit.title` | side         | côté      | جانب (was جهة, owner request)                  |
| `section2.title`      | surplus food | invendus  | فائض الطعام (was الطعام الفائض, owner request) |
| `section2.title`      | savings      | économies | توفير (unchanged)                              |
| `section4.title`      | THREE        | TROIS     | **ثلاث, kept**                                 |

**ثلاث stays as ثلاث, not ثلاثة.** Arabic numerals 3-10 take the opposite gender
of the singular counted noun. خطوة (step) is feminine, so the numeral is the
masculine form ثلاث: "ثلاث خطوات" is correct, and "ثلاثة خطوات" would be a
grammar error. The owner's brief allows a different form where the sentence
requires it.

New copy, decorative (`aria-hidden`) and making no new claim:

| Key                | en              | fr           | ar               |
| ------------------ | --------------- | ------------ | ---------------- |
| `hero.trust.note`  | yes, all of it  | oui, tout    | نعم، كله لك      |
| `section5.ctaNote` | ask us anything | écrivez-nous | اسألنا عن أي شيء |

## Placement

| Section        | Ground | Mark                                                       | Play                                 |
| -------------- | ------ | ---------------------------------------------------------- | ------------------------------------ |
| Hero           | teal   | gold circle on "profit"                                    | load, 750ms (hero)                   |
| Hero           | teal   | gold note + back arrow, `sm`+                              | load, after the circle               |
| AudienceSplit  | teal   | gold underline on "side"                                   | reveal                               |
| Section2       | cream  | pink highlighter + green underline                         | reveal, highlighter first            |
| Section3       | cream  | two green spark bursts at the bag                          | none: they ride the bag's `sr-scale` |
| Section4       | teal   | gold circle on "THREE"                                     | reveal (header `introVisible`)       |
| Section5 (FAQ) | cream  | green note + down arrow above the CTA, in flow             | static                               |
| HeroesCta      | cream  | same paths, now from the shared primitives (see Decisions) | static                               |

## Tasks & Acceptance

- [x] DESIGN.md: §13.14 written, §2.2 / §3.4 / §8.3 / §13.13 amended, §22 entry
- [x] Primitives + shared CSS; HeroesCta rebuilt on them (same paths; geometry
      now em-based - see Decisions)
- [x] Copy + tags in en / fr / ar; tag-parity test fails if a locale drops a tag
      (mutation-checked)
- [x] Sections wired; FAQ `mailto` domain corrected (NXDOMAIN, see Decisions)
- [x] Jest: primitives (a11y, tone, play, RTL mirror), tag parity, real section
      renders in en / fr / ar (mutation-checked)
- [x] Playwright behavioural spec: no horizontal overflow and marks inside the
      viewport at 320 / 375 / 640 / 768 / 1280 in en / fr / ar; reduced motion
      and JS off render the marks drawn; draw direction and fill pinned; every
      reveal mark revealed; notes in the annotation face
- [x] type-check, test, check:design green; spacing baseline regenerated only
      for the intended files
- [x] Home visual baselines: diffs inspected by eye, owner signed off the look
      (2026-10-15), the 12 regenerated

## Decisions

- 2026-10-14: **Reveal reuse, per mark.** `useScrollReveal` fires once at 15% of
  the section. That suits marks inside a section heading: the heading is on
  screen when the section reveals. It does not suit marks lower in a tall
  section, which would draw off screen on phones. So the bag sparks ride the
  bag's existing `sr-scale` entrance, and the FAQ note is static. Section 4 has
  no `useScrollReveal`, so its existing `introVisible` state now also sets
  `data-revealed` on the header. No new observer.
- 2026-10-14: **Marks anchor on the word's own inline box**
  (`position: relative; display: inline; white-space: nowrap`), never on the
  section. Insets are in `em`, so the mark scales with the type. `inline` rather
  than `inline-block`, because an atomic inline adds a line-break opportunity
  before the full stop that follows "profit".
- 2026-10-14: **Draw-on uses `stroke-dashoffset` with `pathLength="1"`.** That
  property is paint-only, not layout, and §8.3 rule 1 gets a scoped exception
  for it. The animation fills `backwards` only, so once it ends the stroke falls
  back to a dash-free base style. A browser that mishandles `pathLength` shows a
  dotted stroke for at most one draw, never permanently. Filled marks sweep in
  with `transform: scaleX` on an inner `<g>`. The `<svg>` carries the RTL
  mirror, so the sweep starts at the reading start with no per-direction CSS.
- 2026-10-14: **No `vector-effect: non-scaling-stroke`.** Browsers disagree on
  how it interacts with `pathLength` and dash arrays. Stroke thickness varies a
  little with word width instead, which a marker does anyway.
- 2026-10-14: **Pink is typed out of strokes.** `HighlighterMark` takes no tone
  prop, and the other primitives accept only `'gold' | 'green'`. The DESIGN.md
  rule is enforced by the compiler.
- 2026-10-14: **FAQ `mailto` corrected.** `support@toofreshtoowaste.com` returns
  NXDOMAIN (`nslookup`, 2026-10-14). 46 other references use
  `support@toofreshtowaste.com`. The new note points at this button, so leaving
  it broken would send more people to an address that bounces.
- 2026-10-14: **Correction to the anchoring decision above: no opposing
  insets.** The first browser pass (Playwright at 320/375/768/1280 in en/fr/ar)
  measured the hero loop 0.33em short. An absolutely positioned `<svg>` is a
  replaced element, so CSS 2.1 §10.6.5 ignored `bottom` and sized it from the
  viewBox ratio. Every mark now sets an explicit `width` and `height`.
- 2026-10-14: **Second correction: offsets from the box middle, not shares of
  it.** The inline box is sized by the first font in the stack: 1.11em for
  Comfortaa, 1.25em for Quicksand, 2.11em for Noto Sans Arabic. Share-based
  marks came out twice as tall in Arabic, and the hero loop cut through آخر on
  the line above. The baseline sits 0.32-0.375em below the middle in all three,
  so every mark is now `top: calc(50% ± …em)` with an `em` height.
- 2026-10-14: **The circle takes space after all (0.14em either side).** At
  0.3em of overshoot the loop crossed the next word's first letter: "S" of
  STEPS, خ of خطوات, the "s" of today's. A word space in these faces is only
  0.2-0.26em. Narrowing the loop to fit would have made it cut its own word. The
  margin is part of the server-rendered layout, so nothing shifts. DESIGN.md
  §13.14 Layout records the exception.
- 2026-10-14: **en: the full stop moved inside `<circled>`** ("profit."). The
  loop's end side ran through it. fr and ar have no punctuation after the marked
  word.
- 2026-10-14: **Arabic stacked notes get `rtl:pb-sm`.** Aref Ruqaa's tails hang
  below a `leading-none` line into the arrow under the FAQ note. Caveat's do
  not.
- 2026-10-14: **Notes and arrows take no pointer events or selection**, like the
  other marks. Before this they inherited neither.
- 2026-10-14: **A hydration warning seen during the browser pass predates this
  change.** Section 4's styled-jsx scope classes (`jsx-…`) are on the server
  HTML and not on the client render. Reproduced on a clean `HEAD` with all of
  this work stashed. Not fixed here.

- 2026-10-14: **Adversarial review (four lenses, run as separate agents).**
  Applied:
  - The FAQ note was rendering in Quicksand (system-ui in Arabic): `#faq *`
    outranked `.font-annotation`. Now `#faq *:not(.font-annotation)`, gated by a
    Playwright check that every note is set in Caveat.
  - The FAQ button label lost its centring when it wraps (the old wrapper's
    `text-center md:text-start` also aligned the label). Restored on the anchor.
  - "Pink is typed out of strokes" was overstated: a `className` could repaint a
    mark through twMerge. The tone class now goes last, so it always wins, and a
    test pins it.
  - Dead `relative` removed from the Heroes link.
  - Tests that could pass on a broken page were tightened. Real section renders
    now catch a renamed tag handler and a lost Section 4 `data-revealed`. Note
    copy is read from the messages, not `t()`. The draw direction, `backwards`
    fill and arrowhead delay are read from the live stylesheet. A full scroll
    must reveal every reveal mark. Geometry is asserted against each word.
  - DESIGN.md wording corrected where it did not match the code: durations,
    gestures per section, which marks take space, the spark description, §13.13
    arrow sizes and stroke, and the platform of the `accent-300` value (§19-E18
    annotated).
- 2026-10-14: **Correction: HeroesCta's output is not identical.** The paths are
  verbatim, but the underline is now em-based (about 0.3em tall, against 12px
  before). The phone `down` arrow now mirrors in RTL, which only flips its
  wobble. Arabic stacked notes gain 8px underneath. The look is the same family.
  A pixel-identical claim was wrong.
- 2026-10-14: **Correction: the support-address count was 47, not 46** (at
  `HEAD`, excluding `.env*`).
- 2026-10-14: **Accepted limitations from the edge-case lens.** In each case the
  end state is right, so no added machinery:
  - A reveal mark can draw off screen. On a landscape phone under about 533px
    tall, Section 4's trigger fires before its heading is in view. On arrival by
    `/#faq` or scroll restoration, a section above the viewport reveals as it is
    scrolled back into.
  - A load mark replays when it leaves `display: none` (the hero note crossing
    `sm`) and on each client-side visit to the homepage.
  - On a cold cache the hero note can fade in with the fallback face and then
    swap. It is absolutely positioned, so nothing moves.
- 2026-10-14: **Pre-existing root cause found while testing:** Section 4's
  styled-jsx rules are not in the server HTML. They arrive with hydration, about
  0.6s in, and until then the section has no padding. This is also the hydration
  warning above. Out of scope, recorded for a follow-up (the App Router needs a
  styled-jsx registry, or the styles moved out of styled-jsx).

- 2026-10-15: **Final Playwright run on a fresh build: 388 passed, 14 failed.**
  The new `handdrawn.spec.ts` passes in every locale. The 14 failures, each diff
  inspected by eye:
  - **`home` x12: not regenerated, pending owner sign-off.** The baselines were
    already stale before this work: they still show "Free to join / You keep 81%
    of every bag", which ce5912d2 and b8a51301 removed. The new diffs add the
    gold loop on the headline word and, from tablet up, the hero note. At 1280px
    the circle's 0.14em of room puts "profit." on a line of its own.
  - **`tabs` in `mobile-light-ar` and `tablet-light-ar`: pre-existing.** The
    baseline renders right to left, the build left to right. Reproduced on a
    clean `HEAD` with this work stashed: the identical 1,372-pixel diff. Not
    caused by this change.

- 2026-10-15: **Owner signed off the look ("i like the hand made ui go
  ahead").** The 12 `home` baselines were regenerated and nothing else
  (`playwright test tests/visual/routes.spec.ts -g home --update-snapshots`).
  The Arabic `tabs` failures stay red on purpose, because they predate this
  work. Rollout to the other marketing pages continues in
  `.claude/work/handdrawn-marketing-rollout.md`.

## Open questions

- Non-blocking: the Arabic `tabs` harness renders left to right against a
  right-to-left baseline (pre-existing; see Decisions).

- Non-blocking: Section 4's ground is `hsl(var(--primary))`. That turns light
  teal under `.dark`, where its gold heading (and so the new circle) measures
  1.09. This predates the change. Recorded here, not fixed (out of scope).
- Non-blocking: the Section 4 styled-jsx hydration mismatch (see Decisions). It
  predates the change and is not fixed here.
