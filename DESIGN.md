# DESIGN.md - Too Fresh To Waste Design System

> **This document is the single source of truth for all frontend work** across
> `apps/web`, `apps/mobile`, and `packages/ui`. Visual design, UX behaviour,
> accessibility, responsive behaviour, motion, content hierarchy and interaction
> patterns are all governed here.
>
> **It is derived from the shipped implementation, not invented.** Every value
> was read out of `tailwind.config.ts`, `globals.css`, `layout.tsx`, or
> `apps/mobile/src/design-system/tokens/`, or measured from the compiled CSS.
> Contrast ratios were computed, not estimated.
>
> Where the code and the standard disagree, the gap is recorded in
> [§19 Known Exceptions and Decisions](#19-known-exceptions-and-decisions) with
> a status. Nothing is quietly corrected in prose, and nothing is hidden.

## How to use this document

| You are...                      | Read                                      |
| ------------------------------- | ----------------------------------------- |
| Building a new screen           | §14 UX Standards, then §18 self-review    |
| Building a shared component     | §13 Component Standards, then §20         |
| Picking a colour                | §2. Never pick outside it                 |
| Picking a spacing or size value | §4 (rhythm) and §5 (component dimensions) |
| Introducing a new pattern       | §20 Governance Rule. Do not skip it       |
| Deviating deliberately          | §19. Record it or it is a defect          |

**Precedence:** `CLAUDE.md` (project constraints) > this document > personal
preference. Where this document and a `.claude/rules/*.md` file disagree, **this
document wins** and the rule file is to be corrected; known instances are in
§21.

### Sources of truth

| Concern                     | File                                                 |
| --------------------------- | ---------------------------------------------------- |
| Web colour / type / spacing | `apps/web/tailwind.config.ts`                        |
| Web runtime theme vars      | `apps/web/src/app/globals.css`                       |
| Web font loading            | `apps/web/src/app/[locale]/layout.tsx`               |
| Mobile tokens               | `apps/mobile/src/design-system/tokens/*.ts`          |
| Web primitives              | `apps/web/src/components/ui/*.tsx`                   |
| Cross-app primitives        | `packages/ui/src/components/*.tsx`                   |
| Gap analysis                | [`DESIGN_AUDIT_REPORT.md`](./DESIGN_AUDIT_REPORT.md) |

---

## 1. Foundations

### 1.1 Design philosophy

Too Fresh To Waste asks a stranger to pay, in advance, for a bag whose contents
they cannot see, then to walk to a shop they may not know, before a deadline.
Every pixel is either buying down that risk or adding to it. That is the whole
brief.

**Premium** is precision, not ornament: consistent rhythm, one type scale,
restrained colour, surfaces that hold still. **Friendly** is the two rounded
geometric sans faces, generous radii, plain copy. **Trustworthy** is deep teal
anchoring every persistent surface, and money, pickup codes and countdowns that
are never decorated or ambiguous. **Sustainable** is numbers we can prove, never
stock leaf iconography. **Modern** is flat surfaces, real dark mode, and logical
properties so Arabic is a first-class layout. **Accessible** is WCAG 2.2 AA as a
floor, not a goal.

#### The four pillars, in priority order

When two conflict, the higher wins.

1. **Clarity over beauty.** If a user cannot tell what a bag costs, when it
   expires, or where to collect it, the screen has failed however it looks.
2. **Trust over delight.** No dark patterns, no fake scarcity, no countdown that
   does not reflect a real deadline.
3. **Consistency over novelty.** A screen that invents its own spacing, colour
   or font is a bug, even when prettier in isolation.
4. **Performance over polish.** A blur, shadow or animation that costs frames is
   removed, not tuned. See `.claude/rules/performance.md`.

### 1.2 Brand personality

**Emotional tone**

| We are                             | We are not                          |
| ---------------------------------- | ----------------------------------- |
| Warm, practical, matter-of-fact    | Preachy, guilt-tripping, moralising |
| Proud of small wins                | Grandiose about saving the planet   |
| Local and specific (Tunis, TND)    | Generic global-startup English      |
| Honest about surprise-bag contents | Overpromising what is in the bag    |

Never shame a user for waste. Rescuing food is a good deal _and_ a good deed, in
that order. Lead with the saving; let the impact follow.

**Visual tone.** Flat, breathable, photography-led. Chrome recedes so food does
the emotional work. One accent per viewport. Decoration that encodes no
information is removed.

**Interaction tone.** Responsive and quiet. Feedback within 100ms. Motion
explains where a thing came from and went; it never performs. Destructive
actions always confirm.

### 1.3 Banned decorations

Each was removed from this codebase deliberately. Do not reintroduce them.

- **A hairline rule beside an eyebrow label.** A tracked-out coloured label
  already reads as an eyebrow. Appeared on eight marketing pages in four
  spellings before removal.
- **Tinted radial glows behind content.** They gave the brand green a yellow
  cast on one page and a coral cast on the next. Backgrounds stay flat.
- **Glassmorphism as generic decoration.** See §7.5.
- **The em dash.** Use a spaced hyphen.

---

## 2. Colour System

### 2.1 Brand ramps

**These are the product's identity and are not up for revision.**

The **primary** ramp is byte-identical in `tailwind.config.ts` and
`apps/mobile/src/design-system/tokens/colors.ts`, verified step by step. The
**accent** ramp is **not**: it diverges at 7 of 10 steps between the two files.
Only `50`, `500` and `900` agree. See §19-E18 - always state which platform a
non-500 accent value comes from.

**Primary - teal.** The trust anchor.

| Token         | Hex       | HSL         | Role                                |
| ------------- | --------- | ----------- | ----------------------------------- |
| `primary-50`  | `#EBF3F4` | 186 30% 94% | Subtle wash, selected row           |
| `primary-100` | `#C2DDE0` | 186 33% 82% | Hover tint, container fill          |
| `primary-200` | `#8BC4CB` | 186 38% 67% | Border on teal surfaces             |
| `primary-300` | `#54ACB5` | 186 40% 52% | **Dark-mode primary** (§2.6)        |
| `primary-400` | `#367A81` | 186 41% 36% | Active state                        |
| `primary-500` | `#1E4448` | 186 41% 20% | **Brand primary.** CTA, header, nav |
| `primary-600` | `#18363A` | 186 41% 16% | Pressed                             |
| `primary-700` | `#112528` | 186 41% 11% | Depth, dark ground                  |
| `primary-800` | `#0B1819` | 186 41% 7%  | Max-contrast surface                |
| `primary-900` | `#050A0B` | 186 41% 3%  | Near-black teal                     |

**Accent - coral.** Urgency, never decoration.

**On web, coral is no longer the destructive colour.** `--destructive` resolves
to the `error` red `#D32F2F` as of 2026-09-01 (§19-E2), because coral could not
carry a legible label. Coral keeps the `--accent` fill role and every non-text
mark - icons, borders, indicators - where 3:1 is the bar and it passes. The
`destructive` role in the table below is web-historic; on mobile, where the ramp
is separate, it still applies.

| Token        | Web (`tailwind.config.ts`) | Mobile (`colors.ts`) | Role                             |
| ------------ | -------------------------- | -------------------- | -------------------------------- |
| `accent-300` | `#FFB7B1`                  | `#F04535`            | Highlight, onboarding            |
| `accent-400` | `#FF9F97`                  | `#FF5A52`            | **Dark-mode accent** (§2.6)      |
| `accent-500` | `#F55449`                  | `#F55449`            | Expiry, urgency, destructive     |
| `accent-600` | `#C4433A`                  | `#E03D31`            | Pressed                          |
| `accent-700` | `#93322C`                  | `#C02D22`            | **Accessible coral text** (§2.5) |

Both `accent-700` values clear AA on the coral tint (web 6.83, mobile 5.13), so
neither is a compliance failure - but they are different colours under one name.

**Secondary - gold.** `41 47% 56%` (`#C4A25A`). The accent for the **dark teal
ground only**. Aliases `secondary-light #E2C48A`, `secondary-dark #9A7B35`,
standalone `gold #D4A017`.

**Marketing sub-palette** (`brand.*`, used by `/companies`, `/esg`, editorial):

| Token              | Hex       | Role                                 |
| ------------------ | --------- | ------------------------------------ |
| `brand-cream`      | `#F9F3F0` | Light ground, dashboard ground       |
| `brand-teal`       | `#005250` | Marketing teal fill                  |
| `brand-teal-light` | `#007A78` | Gradient partner                     |
| `brand-dark`       | `#0A1F1E` | Marketing dark ground                |
| `brand-coral`      | `#FF7973` | Marketing coral                      |
| `brand-green`      | `#017C6E` | **Light-surface interactive colour** |
| `brand-deep`       | `#1E4448` | Alias of `primary-500`               |

### 2.2 The one-accent system

**Gold owns the dark ground. `#017C6E` owns the light ground. Coral is reserved
for urgency and destructive states.** One system with a light half and a dark
half, not two competing accents. Two accents made the rollout map read as a
different product from the rest of the site.

`#017C6E` limits are numeric, not stylistic:

| Pairing                    | Ratio | Verdict                           |
| -------------------------- | ----- | --------------------------------- |
| `#017C6E` on white         | 5.11  | Passes AA text                    |
| White on `#017C6E`         | 5.11  | Passes AA text                    |
| `#017C6E` on cream         | 4.65  | Passes AA text                    |
| `#017C6E` on `#1E4448`     | 2.08  | **Banned. Effectively invisible** |
| `#017C6E` beside `#FFA000` | 2.50  | **Banned. Reads as a clash**      |

**Hand-drawn marks follow the same split (§13.14).** Gold marks on the dark teal
ground, `#017C6E` marks on light grounds. The one addition is the **pink
highlighter**: web `accent-300` (`#FFB7B1` in `tailwind.config.ts`, whose role
is already "Highlight"; mobile's `accent-300` is a different colour, §19-E18)
painted _behind_ a word on a light ground, at most once per page. It is a tint
under text, not an accent beside it. Pink is never a stroke, a text colour or a
fill anywhere else, and coral (`accent-500`) is still reserved for urgency.

### 2.3 Light theme - measured contrast

Computed against `background #FFFFFF`. **AA text = 4.5, AA non-text = 3.0.**

| Token              | Hex       | On white | Text | UI   |
| ------------------ | --------- | -------- | ---- | ---- |
| `foreground`       | `#000F0F` | 19.53    | PASS | PASS |
| `muted-foreground` | `#5E6E6D` | 5.35     | PASS | PASS |
| `primary`          | `#1E4448` | 10.63    | PASS | PASS |
| `brand-green`      | `#017C6E` | 5.11     | PASS | PASS |
| `success`          | `#2E7D32` | 5.13     | PASS | PASS |
| `error`            | `#D32F2F` | 4.98     | PASS | PASS |
| `destructive`      | `#EF4343` | 3.78     | FAIL | PASS |
| `accent`           | `#F55347` | 3.38     | FAIL | PASS |
| `info`             | `#2196F3` | 3.12     | FAIL | PASS |
| `warning`          | `#F57C00` | 2.70     | FAIL | FAIL |
| `secondary`        | `#C4A25A` | 2.42     | FAIL | FAIL |
| `border`           | `#E3E8E7` | 1.24     | n/a  | FAIL |

**Binding consequences:**

- `text-warning` and `text-secondary` on a light ground are **banned at any
  size**. They fail even the 3:1 non-text threshold.
- `text-accent`, `text-info` and `text-destructive` on a light ground are
  **banned for text**. They may be non-text marks (icon, rule, indicator) where
  3:1 applies.
- For coloured text on light surfaces use `primary`, `brand-green`, `success`,
  `error`, or the darker ramp shades in §2.5.
- `border` at 1.24 does not meet 1.4.11 for a control boundary. **Fixed** in
  §19-E4: `--input` is darkened to 3.22-3.65 while `--border` stays unchanged.

### 2.4 Foreground pairing - which text colour goes on which fill

Measured. **Use this table; do not guess.**

**The "white text" column is measured against pure `#FFFFFF`.** The tokens
actually ship `#FAFAFA` (`0 0% 98%`), which reads about 0.2 lower -
`destructive` is 4.98 here and 4.76 as shipped. Both clear AA, but measure
against the real foreground when a pairing is close to the line: computing
§19-E31 against pure white is exactly how its recorded figures came out wrong.

| Fill          | White text | Dark ink text | **Approved foreground**    |
| ------------- | ---------- | ------------- | -------------------------- |
| `primary`     | 10.63 PASS | 1.84 FAIL     | **white**                  |
| `success`     | 5.13 PASS  | 3.81 FAIL     | **white**                  |
| `error`       | 4.98 PASS  | 3.92 FAIL     | **white**                  |
| `brand-green` | 5.11 PASS  | -             | **white**                  |
| `secondary`   | 2.42 FAIL  | 8.06 PASS     | **dark ink** `180 100% 3%` |
| `warning`     | 2.70 FAIL  | 7.22 PASS     | **dark ink**               |
| `info`        | 3.12 FAIL  | 6.25 PASS     | **dark ink**               |
| `accent`      | 3.38 FAIL  | 5.76 PASS     | **dark ink**               |
| `destructive` | 4.98 PASS  | 3.92 FAIL     | **white**                  |

**Both rows were reconciled with `globals.css` on 2026-09-01 (§19-E1, §19-E2).**
`--accent-foreground` is now dark ink, and `--destructive` was darkened to the
`error` fill so its white foreground passes. The `destructive` row above is
measured against the new fill; against the previous `0 84% 60%` it read 3.78
FAIL / 5.17 PASS.

The two were fixed from opposite ends on purpose. `accent` moved its
**foreground**, because coral is the brand accent and darkening it would shift
the brand. `destructive` moved its **fill**, because white-on-red is what a
destructive control is expected to look like and dark ink on red reads wrong.

### 2.5 Status badges - the accessible pattern

**The `bg-X/10 text-X` tint pattern fails AA for 7 of 8 status colours** at 12px
semibold. Measured on the 10%-over-white tint:

| Status        | tint + `-500` text | Verdict  |
| ------------- | ------------------ | -------- |
| `primary`     | 8.95               | PASS     |
| `success`     | 4.49               | **FAIL** |
| `error`       | 4.28               | **FAIL** |
| `destructive` | 3.31               | **FAIL** |
| `accent`      | 3.01               | **FAIL** |
| `info`        | 2.82               | **FAIL** |
| `warning`     | 2.45               | **FAIL** |
| `secondary`   | 2.25               | **FAIL** |

**Standard: status badges use a solid fill with the §2.4 approved foreground.**
One pattern, all pass, no new tokens.

```text
PENDING           bg-warning   text-[dark ink]         (7.22)
RESERVED          bg-info      text-[dark ink]         (6.25)
CONFIRMED         bg-primary   text-white              (10.63)
READY_FOR_PICKUP  bg-primary   text-white              (10.63)
PICKED_UP         bg-success   text-white              (5.13)
DRIVER_ASSIGNED   bg-info      text-[dark ink]         (6.25)
OUT_FOR_DELIVERY  bg-info      text-[dark ink]         (6.25)
DELIVERED         bg-success   text-white              (5.13)
CANCELLED         bg-error     text-white              (4.98)
EXPIRED           bg-muted     text-muted-foreground   (4.62)
```

**Both order chains are listed on purpose.** A screen that styles only the
pickup chain leaves every delivery order unstyled.

The softer tint pattern is permitted **only** where the measured pair passes.
Using existing ramp shades, these do:

| Tint background | Text          | Ratio                      |
| --------------- | ------------- | -------------------------- |
| `primary/10`    | `primary-500` | 8.95                       |
| `success/10`    | `success-600` | 6.89                       |
| `error/10`      | `error-600`   | 4.83                       |
| `accent/10`     | `accent-700`  | 6.83 (web) / 5.13 (mobile) |

`warning` and `info` have **no existing ramp shade** reaching 4.5 on their own
tint (best available: `warning-600` 2.80, `info-600` 4.15). They use the solid
fill. Extending those ramps is deferred; see §19-E3.

### 2.6 Dark theme

`darkMode: 'class'`; `ThemeProvider` writes `.dark` onto `<html>`.

**Rule: a token whose light and dark value are identical is a bug.**

_Fixed 2026-08-24._ `body` now applies `bg-background text-foreground`, and the
dark ramp below is live in `globals.css`. `--secondary` is intentionally shared
across themes: it measures 8.06 on the dark ground and needs no dark variant.

**Approved dark ramp.** Taken from the mobile dark theme, which already resolves
this correctly (`darkThemeColors.primary = primary[300]`). Measured against
`background #000F0F` and `card #081717`:

| Token              | Hex       | on bg | on card | Verdict |
| ------------------ | --------- | ----- | ------- | ------- |
| `foreground`       | `#FAFAFA` | 18.71 | 17.57   | PASS    |
| `muted-foreground` | `#839594` | 6.22  | 5.84    | PASS    |
| `primary`          | `#54ACB5` | 7.39  | 6.94    | PASS    |
| `secondary`        | `#C4A25A` | 8.06  | 7.56    | PASS    |
| `accent` (web)     | `#FF9F97` | 9.91  | 9.31    | PASS    |
| `accent` (mobile)  | `#FF5A52` | 6.36  | 5.97    | PASS    |
| `destructive`      | `#E57373` | 6.54  | 6.14    | PASS    |
| `success`          | `#81C784` | 9.71  | 9.11    | PASS    |
| `error`            | `#E57373` | 6.54  | 6.14    | PASS    |
| `warning`          | `#FFB74D` | 11.28 | 10.59   | PASS    |
| `info`             | `#64B5F6` | 8.82  | 8.28    | PASS    |

**`brand-green` has no dark value, so it never stands alone on a themed
surface.** On a card or page that follows the theme, pair it with the dark
`primary`: `text-brand-green dark:text-primary` (`#54ACB5`, 6.94 on `card`).
Alone it would keep `#017C6E` on the dark card: 3.59, below the 4.5 text
minimum. Marketing grounds are fixed, not themed, and keep the §2.2 split. First
use: the admin impact card (2026-11-07).

**In dark mode every semantic fill takes dark-ink text** (all pairings
6.5-11.3). This inverts the light rule in §2.4, which is expected: the fills
lighten, so the ink darkens.

### 2.7 Surfaces

| Role                | Light (web) | Light (mobile) | Dark      |
| ------------------- | ----------- | -------------- | --------- |
| `background`        | `#FFFFFF`   | `#F9F3F0`      | `#000F0F` |
| `card` / `surface`  | `#FFFFFF`   | `#FAFAFA`      | `#081717` |
| `surface-variant`   | `#F5F5F5`   | `#F5F5F5`      | `#2C2C2C` |
| `surface-container` | `#EEEEEE`   | `#EEEEEE`      | `#383838` |
| Dashboard ground    | `#F9F3F0`   | -              | -         |

The white/cream split is **deliberate**: cream reads warmer in-hand on a phone,
white reads cleaner behind marketing photography. Do not harmonise without a
product decision.

### 2.8 Focus colour

| Theme | `--ring`      | Against   | Ratio | Verdict |
| ----- | ------------- | --------- | ----- | ------- |
| Light | `186 41% 20%` | white     | 10.63 | PASS    |
| Dark  | `186 40% 52%` | `#000F0F` | 7.39  | PASS    |

The ring must clear **3:1 against both the control and the ground behind it**.

**The marketing header is the one place the default ring fails**, because its
ground toggles between teal (at rest) and cream (scrolled). It carries an
adaptive ring, defined once beside the other ground-dependent classes:

```tsx
const focusRingClass = isScrolledState
  ? 'focus-visible:ring-primary-500' // teal on cream  = 9.67
  : 'focus-visible:ring-white'; //      white on teal = 10.63
```

Both class names are written out in full so Tailwind's JIT scanner detects them.
**Never build a class name by concatenation** - the utility silently will not be
emitted.

Use `focus-within` on the **wrapper** when an input is a transparent child of a
bordered container: the whole field should light up, not the bare text box.

### 2.9 Colour usage rules

1. **Never write a raw hex or arbitrary colour in a component.** `bg-[#f9f3f0]`
   is a violation even though the value is correct - it is untraceable when the
   token moves.
2. **One accent per viewport.** A coral CTA plus a coral badge above the fold is
   two.
3. **Colour is never the only signal.** Every status pairs with a label or icon.
4. **Never introduce a near-miss.** `#FF7979` beside `brand-coral #FF7973` is
   two brands.
5. **`success` is not the sustainability colour.** Sustainability is the brand
   teal. Green impact stats read as confirmation toasts.
6. **Legitimate raw-hex exceptions, and only these:** `opengraph-image.tsx`
   (Satori does not run Tailwind) and `partner-kit` print/swatch styles where
   the hex _is_ the content.

---

## 3. Typography

### 3.1 Font families

Loaded via `next/font/google` in `app/[locale]/layout.tsx`, self-hosted at build
time. Two rounded geometric sans faces, so headings and body sit in one family
of shapes rather than pairing a serif against a sans.

| Class                            | Stack (`<html>` custom property)                      | Use                                                                 |
| -------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| `font-sans`                      | `--font-sans-stack`: Quicksand + Noto Sans Arabic     | Body, UI, default                                                   |
| `font-heading`                   | `--font-heading-stack`: Comfortaa + Noto Sans Arabic  | H1-H3, brand moments                                                |
| `font-mono`                      | `monospace`                                           | Pickup codes, order IDs                                             |
| `font-annotation`                | `--font-annotation-stack`: Caveat + Aref Ruqaa + Noto | Hand-drawn annotation (§13.13), automatic cover type label (§13.18) |
| `font-display` / `font-playfair` | **aliases of `font-heading`**                         | Legacy. Not for new code                                            |

The stacks are built once, in `lib/font-stacks.ts`, from the values next/font
generates, and set on `<html>` for the page's direction:

```
LTR  Quicksand, Noto Sans Arabic, Quicksand Fallback, Noto Sans Arabic Fallback, system-ui, sans-serif
RTL  Noto Sans Arabic, Quicksand, Noto Sans Arabic Fallback, Quicksand Fallback, system-ui, sans-serif
```

(`font-heading` is the same with Comfortaa. The annotation stack keeps Caveat
first in both directions: it has no Arabic glyphs, so Arabic falls to Aref
Ruqaa.)

Load-bearing rules:

- **Both web faces come before any fallback face or generic family.** The
  browser picks a font per character, top to bottom. `system-ui` (Segoe UI on
  Windows) and the metric fallbacks (`local(Arial)`) carry Arabic glyphs, so
  anything listed before Noto Sans Arabic catches Arabic first. Until 2026-10-20
  each face's own fallback list (`system-ui`, `Tahoma`...) sat between them, and
  Arabic body text rendered in Segoe UI.
- **Never write a font stack by hand, and never read `--font-quicksand`,
  `--font-comfortaa`, `--font-noto-arabic`, `--font-caveat` or
  `--font-aref-ruqaa` directly.** Each is a face plus its fallback, so
  `var(--font-quicksand), var(--font-noto-arabic)` puts the Arial fallback
  before Noto. Use the classes above or the three `--font-*-stack` properties.
  Enforced by `font-stacks.test.ts`.
- **No `fallback` option in the next/font calls.** It replaces the automatic,
  size-matched fallback face (`adjustFontFallback`): with one, the build emits
  no `Quicksand Fallback` at all (verified 2026-10-20), and the swap from
  fallback to web font shifts the layout.
- **On RTL pages Noto comes first** in `font-sans` and `font-heading`, so shared
  glyphs (digits, punctuation, quotes) come from the Arabic face. Noto Sans
  Arabic also covers Latin, so Latin words on Arabic pages are set in Noto's
  Latin, which is drawn to sit with its Arabic. On LTR pages Latin is Quicksand
  and Arabic falls through to Noto.
- **Every `var()` in a font stack must be defined on `<html>` for every
  locale.** A `var()` pointing at an undefined property invalidates the whole
  declaration at computed-value time and the text inherits its parent's face.

**The annotation face is not a third display face.** Caveat (Latin, with French
accents) and Aref Ruqaa (Arabic, the everyday handwritten Ruqaa style) exist
only to make a marketing annotation look written by hand (§13.13). Never for
headings, body, labels, buttons or any text a task depends on. Both load with
`preload: false`; `unicode-range` keeps Aref Ruqaa off en/fr pages.

**One second role, owner decision 2026-12-06: the shop type on the automatic
offer cover (§13.18).** Caveat only, Latin only: in Arabic the cover sets the
type in the body face (Noto Sans Arabic), never Aref Ruqaa. The type label is
decoration on a picture - the shop name beside it is the cover's accessible
name, and no task depends on the type - so the rule above still holds.

**Mobile: Inter, Comfortaa and Noto Sans Arabic, bundled (owner decision
2026-10-28).** One type system for every screen and card, decided once in
`src/design-system/tokens/typography.ts` and taken by role through the `Text`
atom (§3.4). Static files, one per weight, in
`android/app/src/main/assets/fonts`; the file name is the `fontFamily` and the
face's PostScript name. All from Google Fonts, OFL (licence files beside them).

| Face             | Files (= `fontFamily`)                                    | Use                                                                                                           |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Comfortaa        | `Comfortaa-Bold`                                          | Screen and section titles, 20px and up only (§3.6); the automatic cover's shop name (`coverName`, 16, §13.18) |
| Inter            | `Inter-Regular`, `-Medium`, `-SemiBold`, `-Bold`          | Everything else: card titles, body, labels, buttons, numbers                                                  |
| Noto Sans Arabic | `NotoSansArabic-Regular`, `-Medium`, `-SemiBold`, `-Bold` | Arabic, in place of either, at the same weight                                                                |
| Caveat           | `Caveat-SemiBold`                                         | The automatic cover's type label only (`coverTypeHand`, §13.18); Arabic takes `coverTypeBody`                 |

Load-bearing rules:

- **The file carries the weight, so no style sets `fontWeight` beside a bundled
  face.** At 700 React Native looks for `<name>_bold.ttf` and draws the system
  bold when there is none; from Android 9 a heavier requested weight is drawn as
  a fake bold over the file. A weight is chosen with `face(weight)` in the
  tokens or the `Text` atom's `weight` prop, which picks the file. One file per
  weight, not an XML font family: an XML family loses 500 and 600 below Android
  9, and the app supports Android 7.
- **Arabic is picked at render.** Inter and Comfortaa have no Arabic letters.
  The `Text` atom swaps a bundled face for the Noto Sans Arabic face of the same
  weight when the app is in Arabic (`isAppRTL()`) or the text is in Arabic
  script (a store called "مخبزة البحيرة" in the English app). Comfortaa titles
  take Noto Sans Arabic Bold.
- **iOS keeps the system face until the files are registered** (`UIAppFonts` and
  the Xcode resources, which need a Mac). `face()` gives iOS the system face at
  the same weight, so iOS never asks for a font it does not have.
- **Fraunces and Bebas Neue are retired** (§19-E40, E43, E44 superseded). Their
  files leave the app once no screen names them.

Enforced by `tokens/__tests__/typographyFaces.test.ts` (every face has its file,
no `fontWeight` beside one, Comfortaa at 20px and up except the cover's
`coverName`, Caveat in `coverTypeHand` only, numbers tabular) and
`typographyBudget.test.ts` (hand-set sizes, weights, families and line heights
outside the tokens, a ratchet that ends at zero).

### 3.2 Type scale

**Smaller at every step than the Tailwind default. `text-base` is 14px, not
16px.** Shared by web `tailwind.config.ts` and mobile `typography.ts`.

| Class       | Size | LH   | Computed | Role                              |
| ----------- | ---- | ---- | -------- | --------------------------------- |
| `text-xs`   | 10px | 1.4  | 14px     | Legal, timestamps. Never UI copy  |
| `text-sm`   | 12px | 1.4  | 17px     | Caption, table cell, helper text  |
| `text-base` | 14px | 1.5  | 21px     | **Default body**                  |
| `text-md`   | 16px | 1.5  | 24px     | Long-form body, mobile input text |
| `text-lg`   | 18px | 1.5  | 27px     | Lead paragraph, card title        |
| `text-xl`   | 20px | 1.5  | 30px     | H4, section subhead               |
| `text-2xl`  | 24px | 1.4  | 34px     | H3                                |
| `text-3xl`  | 28px | 1.4  | 39px     | H2 mobile                         |
| `text-4xl`  | 32px | 1.25 | 40px     | H2 desktop, H1 mobile             |
| `text-5xl`  | 36px | 1.25 | 45px     | H1                                |
| `text-6xl`  | 42px | 1.25 | 53px     | Hero, marketing only              |
| `text-7xl`  | 48px | 1.25 | 60px     | Display hero, marketing only      |

### 3.3 Weights and letter spacing

| Weight     | Value | Use                          |
| ---------- | ----- | ---------------------------- |
| `regular`  | 400   | Body                         |
| `medium`   | 500   | Labels, H5/H6, button text   |
| `semibold` | 600   | H3/H4, badges, table headers |
| `bold`     | 700   | H1/H2, prices                |

Thin/light (100/300) and extrabold/black (800/900) exist in the mobile token
file but are **not approved for product UI**.

| Tracking | Value | Use                 |
| -------- | ----- | ------------------- |
| `tight`  | -0.25 | 28px and above only |
| `normal` | 0     | Everything else     |
| `wide`   | +0.25 | Labels, button text |
| `wider`  | +0.5  | Overline, badges    |
| `widest` | +1    | Pickup codes        |

**Never tighten body text.** `tracking-tight` at 28px and up only.

### 3.4 Semantic roles

Use these combinations. Do not assemble new ones.

| Role              | Web classes                                                                          | Mobile token                                                               |
| ----------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| **Display**       | `font-heading text-6xl md:text-7xl font-bold tracking-tight`                         | `display.large`                                                            |
| **H1**            | `font-heading text-4xl md:text-5xl font-bold tracking-tight`                         | `headline.large`                                                           |
| **H2**            | `font-heading text-3xl md:text-4xl font-semibold tracking-tight`                     | `headline.medium`                                                          |
| **H3**            | `font-heading text-2xl font-semibold`                                                | `headline.small`                                                           |
| **H4**            | `font-sans text-xl font-semibold`                                                    | `title.large`                                                              |
| **H5**            | `font-sans text-lg font-medium`                                                      | `title.medium`                                                             |
| **H6**            | `font-sans text-md font-medium`                                                      | `title.small`                                                              |
| **Body**          | `text-base font-normal text-foreground`                                              | `body.medium`                                                              |
| **Body long**     | `text-md font-normal leading-relaxed`                                                | `body.large`                                                               |
| **Body small**    | `text-sm font-normal`                                                                | `body.small`                                                               |
| **Lead**          | `text-lg text-muted-foreground leading-relaxed`                                      | -                                                                          |
| **Label**         | `text-sm font-medium tracking-wide`                                                  | `label.medium`                                                             |
| **Caption**       | `text-sm text-muted-foreground`                                                      | `body.small`                                                               |
| **Overline**      | `text-sm font-semibold uppercase tracking-wider`                                     | -                                                                          |
| **Button**        | `text-base font-medium tracking-wide`                                                | `label.large`                                                              |
| **Badge**         | `text-xs font-semibold uppercase tracking-wider`                                     | `badge`                                                                    |
| **Screen title**  | -                                                                                    | `screenTitle` (Comfortaa 24)                                               |
| **Section title** | -                                                                                    | `sectionTitle` (Comfortaa 20)                                              |
| **Card title**    | -                                                                                    | `cardTitle` (Inter SemiBold 16)                                            |
| **Annotation**    | `font-annotation text-xl sm:text-2xl md:text-3xl text-brand-green`                   | -                                                                          |
| **Cover name**    | `font-heading text-md font-bold text-primary-500` (§13.18)                           | `coverName` (Comfortaa 16)                                                 |
| **Cover type**    | `font-annotation text-lg text-brand-green`; Arabic `font-sans text-sm font-semibold` | `coverTypeHand` (Caveat SemiBold 18); Arabic `coverTypeBody` (SemiBold 12) |

**Annotation on the dark teal ground** uses `text-secondary` (gold, 4.38 on
`primary-500`) in place of `text-brand-green`, which measures 2.08 there (§2.2).
Same face, sizes and rotation.

**Phones get the smaller step (`text-xl`, 20px), owner decision 2026-10-18.**
The notes were hidden below `sm` because they did not fit beside their targets;
shown in flow instead, they read as the same gesture as on a laptop at a size
that leaves the copy room. `HandNote` carries the role, so every note takes it.

### 3.5 Numeric and data typography

Money and countdowns are the highest-trust content in the product.

| Role               | Classes                                                     |
| ------------------ | ----------------------------------------------------------- |
| **Price**          | `font-sans text-xl font-bold tabular-nums`                  |
| **Original price** | `text-sm font-normal line-through text-muted-foreground`    |
| **Savings**        | `text-sm font-semibold tabular-nums`                        |
| **Pickup code**    | `font-mono text-4xl font-bold tracking-widest tabular-nums` |
| **Countdown**      | `text-base font-semibold tabular-nums`                      |
| **Table numeric**  | `text-base tabular-nums text-end`                           |
| **Stat figure**    | `text-3xl font-bold tabular-nums`                           |

**`tabular-nums` is mandatory on every number that changes in place.** Without
it digits have different widths and the value jitters as it updates. This is the
most common numeric-typography defect.

Mobile takes these by role: `price` (Inter Bold 18), `priceLarge` (24, the one
price a screen is about), `priceOriginal` (12, struck through), `number` (Inter
SemiBold 14: quantity, countdown, distance, rating, points) and `stat` (Inter
Bold 28). Every one is tabular.

Currency always renders as **TND** through the shared formatter, never
string-concatenated.

### 3.6 Typography rules

1. **One `<h1>` per page.** Levels never skip. Style with classes, not by
   choosing a different tag.
2. **`font-heading` stops at H3.** Comfortaa's wide rounded counters hurt
   legibility at UI sizes.
3. **Measure 60-75 characters.** `max-w-prose` or `max-w-2xl`. A hero line that
   wraps six times is a design failure.
4. **Never `text-xs` for anything actionable or required.** 10px fails on a
   phone in daylight.
5. **Never `text-justify`.** Rivers in Latin, worse in Arabic.
6. **Arabic runs ~15% taller.** Never fix a heading's height; let it grow.
7. **French runs ~30% longer than English.** Buttons and labels must not be
   width-locked to the English string.

---

## 4. Spacing System

### 4.1 The named scale (approved)

**Spacing is expressed in named tokens.** These values match
`apps/mobile/src/design-system/tokens/spacing.ts` exactly, so web and mobile
share one rhythm.

| Token | Value | Intended use                       | Example                        |
| ----- | ----- | ---------------------------------- | ------------------------------ |
| `xxs` | 2px   | Hairline gaps, badge inner padding | Badge `py-xxs`                 |
| `xs`  | 4px   | The two things are one thing       | Icon-to-label gap              |
| `sm`  | 8px   | Directly related elements          | Label to input; chips in a row |
| `md`  | 16px  | **Default.** Siblings in a group   | Card padding, form field gap   |
| `lg`  | 24px  | Distinct groups inside one block   | Comfortable card padding       |
| `xl`  | 32px  | Separate blocks within a section   | Form section separation        |
| `2xl` | 40px  | Section padding, mobile            | Marketing section `py`         |
| `3xl` | 48px  | Section separation, mobile         | Between marketing sections     |
| `4xl` | 64px  | Section separation, desktop        | Between marketing sections     |
| `5xl` | 80px  | Major section break                | Hero to first section          |
| `6xl` | 96px  | Hero padding, desktop              | Hero `py`                      |

**Proximity encodes relationship.** Two things 16px apart are claimed to be
siblings. Space is the cheapest hierarchy available and the first thing to fix
when a screen feels wrong.

| Distance | Meaning                                                 |
| -------- | ------------------------------------------------------- |
| 4px      | The two things are one thing (icon + its label)         |
| 8px      | Directly related (label and its input)                  |
| 16px     | Siblings in a group (fields in a form, cards in a grid) |
| 24px     | Distinct groups inside one block                        |
| 32-48px  | Separate blocks within a section                        |
| 64-96px  | Separate sections of a page                             |

### 4.2 Tailwind's numeric keys stay at their defaults

**Do not overload Tailwind's numeric spacing keys with a semantic scale.** This
is a hard rule. The reason is documented at length in `DESIGN_AUDIT_REPORT.md`
Part 1, which describes the config **as it was**: it overloaded the numeric
keys, and that was then the product's largest open defect. It no longer does -
see `RESOLVED` below.

- Named tokens (`p-md`, `gap-lg`) carry **semantic rhythm**.
- Numeric keys (`p-1`, `p-4`, `gap-2`) keep **Tailwind's default `n x 4px`** and
  remain available for fine-grained values the named scale does not cover, such
  as the 12px step between `sm` and `md`.

Both are legitimate. What is not legitimate is redefining `4` to mean something
other than 16px, because every shadcn primitive, every copied snippet and every
developer's muscle memory assumes the default.

§19-E5 is `RESOLVED`: the numeric keys in `apps/web` now mean what they say.
Verified by resolving the config rather than by reading it - `p-3` is `0.75rem`
(12px) and `p-5` is `1.25rem` (20px), with the named tokens sitting alongside
them untouched.

#### Mobile carries the same two numeric steps

Mobile has no Tailwind, so its scale is a plain object and the numeric keys have
to be declared. `spacingTokens.base` therefore holds `3: 12` and `5: 20`
alongside the named tokens, and they mean exactly what the web keys of the same
name mean - `n x 4px`.

```ts
const { base: sp } = spacingTokens;
paddingHorizontal: sp[3]; // 12px, the same value as web's p-3
```

This was decision **MD1** (`MOBILE_DESIGN_DECISION_BRIEF.md`), approved
2026-08-25. 12px and 20px were already the two most-used spacing values in the
mobile app - 323 literals between them - so the scale was what needed to change,
not the usage.

**They are sub-steps, not peers.** Reach for a named token when either would do;
the numeric keys exist for the gaps the named scale deliberately leaves. Adding
them to the named table in §4.1 was rejected precisely to keep that table
identical on both platforms.

### 4.3 Arbitrary values

`p-[13px]` is a defect unless justified in §19. If a value is needed repeatedly
and does not exist, that is a §20 governance event: add the token, do not
sprinkle the literal.

Prefer `gap-*` and `space-y-*` on the container over per-child margins. Margins
collapse, do not respond to `flex`/`grid` reordering, and break in RTL far more
often than gap does.

---

## 5. Sizing System

**Component dimensions are not layout spacing.** A button's height is a
component decision; the space between two buttons is a layout decision. They use
different token sets and must never be conflated.

These values are taken from `apps/mobile/src/design-system/tokens/spacing.ts`
(`sizing`), which is the more complete of the two implementations.

### 5.1 Control heights

| Component    | `sm` | `md` (default) | `lg` | `xl` |
| ------------ | ---- | -------------- | ---- | ---- |
| **Button**   | 36px | 40px           | 48px | 56px |
| **Input**    | 36px | 44px           | 52px | -    |
| **Select**   | 36px | 44px           | 52px | -    |
| **Textarea** | -    | min 80px       | -    | -    |

Inputs are taller than buttons at `md` (44 vs 40) on purpose: an input is a
touch target that must also accommodate a text caret and a visible label
relationship.

`sm` controls are for **dense desktop contexts only** and must still carry a
44px hit area via padding (§11.4).

### 5.2 Icons

| Token | Size | Use                                        |
| ----- | ---- | ------------------------------------------ |
| `xs`  | 12px | Inline marks inside dense text             |
| `sm`  | 16px | **Default.** Inside buttons, inputs, chips |
| `md`  | 20px | Standalone UI icon, list row               |
| `lg`  | 24px | Navigation, section header                 |
| `xl`  | 32px | Feature icon                               |
| `2xl` | 40px | Empty-state icon (small)                   |
| `3xl` | 48px | Empty-state icon (standard)                |

**Icon sizes are a fixed set.** Inconsistent icon sizing is one of the fastest
ways a UI reads as unfinished. An icon inside a button is always 16px.

### 5.3 Avatars

| Token | Size | Use                             |
| ----- | ---- | ------------------------------- |
| `xs`  | 24px | Inline mention, dense table row |
| `sm`  | 32px | List row                        |
| `md`  | 40px | **Default.** Header, nav        |
| `lg`  | 48px | Card, comment                   |
| `xl`  | 64px | Profile summary                 |
| `2xl` | 80px | Profile header                  |
| `3xl` | 96px | Profile page hero               |

Resolution order is always `profileImage > avatar > null`, then initials
fallback. Never render an empty grey circle.

### 5.4 Badges

| Token | Height | Use                       |
| ----- | ------ | ------------------------- |
| `xs`  | 16px   | Notification dot          |
| `sm`  | 20px   | Count indicator           |
| `md`  | 24px   | **Default.** Status badge |
| `lg`  | 28px   | Prominent status          |

### 5.5 Navigation and layout chrome

| Element               | Size                                         |
| --------------------- | -------------------------------------------- |
| Marketing header      | 64px                                         |
| Dashboard sidebar     | 256px expanded / 64px collapsed              |
| Mobile bottom tab bar | 56px + bottom safe-area inset (app: §19-E38) |
| Table row (min)       | 48px                                         |
| Card image            | 200px (mobile token), or `aspect-[4/3]`      |
| Card min-height       | 120px                                        |
| Card max-width        | 400px                                        |
| Modal max-width       | 560px                                        |

### 5.6 Touch targets

| Standard            | Minimum                          |
| ------------------- | -------------------------------- |
| WCAG 2.2 AA (2.5.8) | 24 x 24 px                       |
| iOS HIG             | 44 x 44 px                       |
| Material 3          | 48 x 48 px                       |
| **This product**    | **44 x 44 px**, 48px for primary |

Minimum 8px between adjacent targets. A 16px glyph may be the visual size as
long as the **hit area** is padded to 44px.

---

## 6. Radius System

### 6.1 The unified scale (approved)

One scale for web and mobile. These are the values already in
`apps/mobile/src/design-system/tokens/spacing.ts`; web currently disagrees and
must migrate (§19-E6).

| Token  | Value  | Use                                        |
| ------ | ------ | ------------------------------------------ |
| `none` | 0      | Full-bleed media, table cells              |
| `xs`   | 2px    | Hairline chips                             |
| `sm`   | 4px    | Nested elements inside a rounded container |
| `md`   | 8px    | **Default.** Buttons, inputs, selects      |
| `lg`   | 12px   | Cards, dropdowns, popovers                 |
| `xl`   | 16px   | Modals, sheets, large surfaces             |
| `2xl`  | 20px   | Marketing feature cards                    |
| `3xl`  | 24px   | Hero media                                 |
| `full` | 9999px | Pills, badges, avatars, toggles            |

### 6.2 Rules

1. **Nested radii decrease inward.** A `lg` card containing a button uses `md`,
   not `lg`. Equal radii at different depths read as misalignment.
2. **One radius family per surface.** Never mix `md` and `xl` on sibling
   elements.
3. **Never an arbitrary radius.** `rounded-[7px]` is a defect.
4. **`full` is for genuinely pill-shaped things only** - badges, avatars,
   toggles. A `rounded-full` button on a rectangular layout reads as a different
   product.

---

## 7. Elevation System

### 7.1 The principle

**Elevation encodes distance from the page, and distance means interactivity or
transience.** A raised surface is either something you can act on or something
that will go away. A permanently raised surface that does neither is noise.

Prefer a **border** for structure and a **shadow** for lift. Do not use both at
full strength on one element: a bordered card with a heavy shadow reads as two
containers.

### 7.2 Web shadow scale

| Token        | Value                                                 | Use                        |
| ------------ | ----------------------------------------------------- | -------------------------- |
| `shadow-xs`  | `0 1px 2px rgba(0,0,0,.05)`                           | Resting input, subtle chip |
| `shadow-sm`  | `0 1px 3px rgba(0,0,0,.1), 0 1px 2px rgba(0,0,0,.06)` | **Card at rest** (default) |
| `shadow`     | `0 4px 6px -1px rgba(0,0,0,.1)`                       | Card hover, raised button  |
| `shadow-md`  | `0 8px 10px -2px rgba(0,0,0,.1)`                      | Dropdown, popover          |
| `shadow-lg`  | `0 12px 16px -4px rgba(0,0,0,.1)`                     | Sticky bar, drawer edge    |
| `shadow-xl`  | `0 16px 24px -8px rgba(0,0,0,.1)`                     | Modal                      |
| `shadow-2xl` | `0 24px 48px -12px rgba(0,0,0,.25)`                   | Hero image, feature only   |

**Brand-tinted shadows** (teal or coral, never grey) for brand surfaces:
`shadow-teal-sm`, `shadow-teal-form` (auth/signup card), `shadow-soft`,
`shadow-elegant`, `shadow-coral`, `shadow-glow-coral` (sparingly).

### 7.3 Mobile elevation

React Native needs both; they are not interchangeable.

| Level | iOS (offset / opacity / radius) | Android `elevation` |
| ----- | ------------------------------- | ------------------- |
| `xs`  | `0,1` / .05 / 2                 | 1                   |
| `sm`  | `0,2` / .10 / 3                 | 2                   |
| `md`  | `0,4` / .15 / 6                 | 4                   |
| `lg`  | `0,8` / .20 / 12                | 8                   |
| `xl`  | `0,12` / .25 / 16               | 12                  |
| `2xl` | `0,16` / .30 / 24               | 16                  |

Always apply through the `shadows` token export. iOS shadow props are silently
ignored on Android and `elevation` is ignored on iOS.

### 7.4 When NOT to use a shadow

- On a flat page section. Sections separate by ground colour, not lift.
- On a disabled control. Disabled means inert; inert means flat.
- On more than two stacked layers. Three shadows deep is unreadable.
- **On the dark ground.** Shadows are invisible on `#081717`. Use a 1px border
  at `rgba(255,255,255,.08)` instead - **surface contrast is the dark-mode
  equivalent of elevation.**
- On a list of many cards above `shadow-sm`. Fifty lifted cards read as static.

### 7.5 Blur and glassmorphism

**`backdrop-filter` is not decoration.** It forces a repaint of everything
behind it every frame.

**Permitted only on:** the fixed marketing header, and modal/drawer overlays.

**Banned on:** any scrolling surface, cards, list rows, dashboard panels,
sidebars. The `.glass` utility in `globals.css` is currently defined as a
general dashboard utility; that is a defect (§19-E7).

### 7.6 Layering (z-index)

Only these values. Never an arbitrary `z-[9999]`.

| Layer             | z-index |
| ----------------- | ------- |
| Base content      | `z-0`   |
| Sticky header     | `z-10`  |
| Dropdown, popover | `z-20`  |
| Sticky CTA bar    | `z-30`  |
| Drawer / sheet    | `z-40`  |
| Modal + overlay   | `z-50`  |
| Toast             | `z-50`  |

---

## 8. Motion

From `apps/mobile/src/design-system/tokens/motion.ts`.

### 8.1 Duration

| Token     | Value | Use                              |
| --------- | ----- | -------------------------------- |
| `instant` | 0ms   | State that must not animate      |
| `fast`    | 150ms | Hover, focus, small state change |
| `normal`  | 250ms | **Default.** Standard transition |
| `slow`    | 350ms | Complex reveal, page transition  |
| `slower`  | 500ms | Loading, complex reveal          |
| `slowest` | 750ms | Hero, onboarding                 |

Anything over 400ms on a routine interaction reads as lag, not polish.

### 8.2 Easing

| Token        | Curve                              | Use                   |
| ------------ | ---------------------------------- | --------------------- |
| `standard`   | `cubic-bezier(0.4, 0, 0.2, 1)`     | Default entrance/exit |
| `decelerate` | `cubic-bezier(0, 0, 0.2, 1)`       | Entering the screen   |
| `accelerate` | `cubic-bezier(0.4, 0, 1, 1)`       | Leaving the screen    |
| `sharp`      | `cubic-bezier(0.4, 0, 0.6, 1)`     | Temporary elements    |
| `bounce`     | `cubic-bezier(.68,-.55,.265,1.55)` | Celebration only      |

Mobile springs: `gentle` (d15/s120), `standard` (d20/s150), `bouncy` (d10/s120),
`quick` (d25/s200, m0.8).

### 8.3 Rules

1. **Animate `transform` and `opacity` only.** Never animate layout properties
   (`width`, `height`, `top`, `margin`); they trigger layout on every frame.
2. **Motion explains, never performs.** If removing it loses no information, it
   was decoration.
3. **`prefers-reduced-motion` is mandatory.** Reduce to opacity fades; disable
   parallax, marquees and float loops entirely.
4. **Nothing flashes more than three times per second** (WCAG 2.3.1).
5. **Never animate a value the user is reading.** Prices and countdowns update
   instantly.
6. **Exception to rule 1: the hand-drawn draw-on (§13.14).** A pen stroke may
   animate `stroke-dashoffset` to draw itself in. It is paint-only (no layout),
   on a mark no bigger than the word or note it belongs to, and runs once per
   page view, never in a loop. (A mark that appears at a breakpoint, leaving
   `display: none`, replays then; accepted.) Filled marks still use `transform`.
   Nothing else may animate a paint property.

### 8.4 Scroll reveal (marketing)

One entrance for every marketing page, taken from `/parcless-bag` at the owner's
request (2026-10-21): content rises into place as each piece scrolls into view,
rather than a whole section appearing at once.

| Property | Value                                                                                                            |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| Trigger  | each element, once, when 12% of it is in view (or, for one too tall for that, once its top is 12% up the screen) |
| Duration | 700ms (inside `slowest`)                                                                                         |
| Easing   | `cubic-bezier(0.25, 0.46, 0.45, 0.94)` (an ease-out)                                                             |
| Rise     | `sr-up` 36px; `sr-left` / `sr-right` 60px; `sr-scale` 0.85                                                       |
| Stagger  | `sr-d1` to `sr-d4`: 100ms steps                                                                                  |

- **Opt in with a class, nothing else.** `sr-up` (or a sideways / scale variant)
  on the element; `sr-d1`-`sr-d4` or an authored `--sr-delay` to stagger
  siblings that enter together. `ScrollRevealObserver`, mounted once in the
  marketing layout, finds every one, including ones rendered later.
- **Never on the hero or anything above the fold.** It would start invisible on
  load. The hero keeps its own `load` entrance.
- **Never on a control the user is about to use** (a form field, a filter).
  Headings, copy blocks, cards and figures only.
- **A CSS animation of the `translate` / `scale` properties** (the transform
  family, so §8.3 rule 1 holds), never a transition of `transform`: it composes
  with an element's own tilt or hover lift and leaves its hover transitions
  alone, so the class can go straight on a card.
- Hidden only under `@media (scripting: enabled)`; reduced motion keeps a 350ms
  fade with no movement (§8.3 rule 3).
- Sideways entrances need `overflow-x-clip` on their section
  (`scroll-reveal-clip.test.tsx`).

---

## 9. Responsive Behaviour

### 9.1 Breakpoints

| Token | Min width | Device class               | Status                    |
| ----- | --------- | -------------------------- | ------------------------- |
| `xs`  | 360px     | Smallest phone             | **0 usages** - see §19-E8 |
| `sm`  | 640px     | Large phone / small tablet | 398 usages                |
| `md`  | 768px     | Tablet portrait            | 275 usages                |
| `lg`  | 1024px    | Tablet landscape / laptop  | 499 usages                |
| `xl`  | 1280px    | Desktop                    | 43 usages                 |
| `2xl` | 1536px    | Large desktop              | **0 usages** - see §19-E8 |

**360px is the floor.** Nothing may overflow horizontally at 360px. The body
never scrolls sideways; wide content scrolls inside its own `overflow-x-auto`
container.

### 9.2 What actually changes at each breakpoint

Defining breakpoints is not enough. This is the required behaviour.

#### Mobile (< 640px)

- **Layout:** single column. Everything stacks.
- **Navigation:** bottom tab bar (app) or hamburger sheet (marketing). No
  horizontal nav.
- **Tables:** become a card per row. Never a horizontal scroll.
- **Modals:** become bottom sheets.
- **Filters:** full-screen or bottom sheet with an explicit Apply.
- **Primary action:** fixed bottom bar, inside the thumb zone.
- **Container gutter:** 16px (`px-md`). Never zero.
- **Type:** H1 at `text-4xl`, H2 at `text-3xl`.
- **Grids:** offer cards 1 across; stat tiles 2 across.
- **Images:** full-bleed edge to edge is acceptable here and only here.

#### Tablet (640px - 1023px)

- **Layout:** two columns where content genuinely pairs. Do not split a form.
- **Navigation:** marketing header expands to inline links; app keeps tabs.
- **Tables:** may become a real table if it has 4 columns or fewer.
- **Modals:** centred dialogs return.
- **Grids:** offer cards 2 across; feature blocks 2 across.
- **Container gutter:** 24px (`px-lg`).
- **Sidebar:** still collapsed or off-canvas.

#### Desktop (1024px - 1279px)

- **Layout:** full multi-column. Sidebar becomes persistent at 256px.
- **Navigation:** full header nav; dashboard sidebar expanded.
- **Tables:** full table with sticky header.
- **Filters:** inline sidebar, applied live, no Apply button.
- **Grids:** offer cards 3 across; feature blocks 3 across.
- **Container:** `max-w-7xl` (1280px), gutter 32px (`px-xl`).
- **Type:** H1 at `text-5xl`, H2 at `text-4xl`.
- **Hover states become meaningful** - and must never be the only affordance.

#### Large desktop (>= 1280px)

- **Content does not keep growing.** The container caps at `max-w-7xl`; extra
  width becomes margin. Line length is a readability constraint, not a leftover.
- **Grids:** offer cards 4 across maximum. Beyond that, cards shrink below their
  legible minimum.
- **Dashboard:** may show a third column (detail panel) instead of a drawer.
- **Never** scale type up further. `text-7xl` is the ceiling.

### 9.3 Containers

| Context                  | Width                | Gutter                    |
| ------------------------ | -------------------- | ------------------------- |
| Marketing section        | `max-w-7xl` (1280px) | `px-md md:px-lg lg:px-xl` |
| Long-form / legal / blog | `max-w-3xl` (768px)  | `px-md md:px-lg`          |
| Dashboard content        | full width           | `p-md md:p-lg`            |
| Form / auth card         | `max-w-md` (448px)   | centred, `p-lg`           |
| Modal                    | `max-w-lg` (512px)   | `p-lg`                    |

Always `mx-auto` on a `max-w-*` container.

### 9.4 Section rhythm

| Context                     | Vertical padding             |
| --------------------------- | ---------------------------- |
| Marketing section (mobile)  | `py-3xl` (48px)              |
| Marketing section (desktop) | `py-4xl lg:py-5xl` (64-80px) |
| Hero                        | `py-5xl lg:py-6xl` (80-96px) |
| Dashboard section           | `py-lg` (24px)               |
| Between cards in a list     | `gap-md` (16px)              |

Sections alternate ground colour (white / cream / deep teal). **Never two
adjacent sections with the same ground and no divider** - the page reads as one
undifferentiated scroll.

### 9.5 Dashboard shell

`fixed inset-0`, **never `h-screen`**. `h-screen` plus an inner scroll container
produces a double scrollbar and, on iOS Safari, a viewport that changes height
as the URL bar hides.

```tsx
<div className='fixed inset-0 flex flex-col bg-background'>
  <Header />
  <div className='flex flex-1 min-h-0 overflow-hidden'>
    <Sidebar />
    <main className='flex-1 overflow-y-auto overscroll-contain min-h-0'>
      {children}
    </main>
  </div>
</div>
```

`min-h-0` on both the row and the `main` is required: a flex child defaults to
`min-height: auto` and refuses to shrink, so the scroll container never forms.

### 9.6 Mobile-specific behaviour

**Thumb zones.** Design at 360px, then let it grow.

| Zone                 | Region       | Put here                         |
| -------------------- | ------------ | -------------------------------- |
| **Easy** (thumb arc) | Bottom third | Primary CTA, tabs, sheet actions |
| **Stretch**          | Middle       | Content, scrollable lists        |
| **Hard**             | Top corners  | Back, close, rarely-used only    |

Primary actions belong at the bottom. A "Reserve bag" button at the top of a
phone screen requires a hand shuffle at the exact moment of commitment.
Destructive and confirming actions are never adjacent in the easy zone.

**Safe areas.** Respect `env(safe-area-inset-*)` on web and
`useSafeAreaInsets()` on mobile. Bottom bars add the bottom inset to their
**padding**, never their height.

Under edge-to-edge Android (`edgeToEdgeEnabled=true`), never pass `translucent`
or `backgroundColor` to `<StatusBar>`. Both are no-ops that route into React
Native's deprecated path.

---

## 10. RTL and Localization

**Arabic is a production locale.** Locales are `en` (default), `fr`, `ar` (RTL).
French is the primary commercial language for Tunisian search volume; write
French copy first and translate outward.

### 10.1 Logical properties are the default

| Use                           | Not                           |
| ----------------------------- | ----------------------------- |
| `ms-*` / `me-*`               | `ml-*` / `mr-*`               |
| `ps-*` / `pe-*`               | `pl-*` / `pr-*`               |
| `start-*` / `end-*`           | `left-*` / `right-*`          |
| `text-start` / `text-end`     | `text-left` / `text-right`    |
| `border-s` / `border-e`       | `border-l` / `border-r`       |
| `rounded-s-*` / `rounded-e-*` | `rounded-l-*` / `rounded-r-*` |

`left-*` and `right-*` are the highest risk, because absolutely-positioned
elements do not mirror: a "new" badge pinned `right-2` lands on the wrong side
of every card in Arabic.

### 10.2 Physical values require justification

A physical property is permitted **only** when the thing genuinely does not
mirror, and the justification must be recorded in §19. Legitimate cases:

- **Media that is not directionally neutral** - a logo lockup, a photograph.
- **Content locked to LTR** - code blocks, URLs, IBANs, phone numbers.
- **A chart axis** where the data convention is fixed.

Everything else mirrors.

### 10.3 Direction is never hardcoded

`next-intl` sets `dir` on the document. Never write `dir="rtl"` in a component,
and never branch a component on locale to flip a layout - that is what logical
properties are for.

### 10.4 Translation completeness

**Translations are atomic.** A key is added to `en`, `fr` and `ar` **plus the
namespace arrays**, in the same commit. A key present in one locale is a defect,
not a to-do.

**No technical text ever reaches a user.** Every `catch` renders a translated
message. A stack trace, HTTP status or Mongo error in the UI is a defect.

### 10.5 Layout tolerance

| Locale  | Relative length           | Consequence                                 |
| ------- | ------------------------- | ------------------------------------------- |
| English | baseline                  | -                                           |
| French  | ~+30%                     | Buttons and labels must not be width-locked |
| Arabic  | ~-10% width, ~+15% height | Never fix a heading's height                |

Test every screen in Arabic before calling it done. Numbers, currency and dates
go through the locale-aware formatters, never manual concatenation.

---

## 11. Accessibility

**Target: WCAG 2.2 Level AA. This is a release gate, not an aspiration.**

### 11.1 Contrast

| Content                                | Minimum                          |
| -------------------------------------- | -------------------------------- |
| Body text (< 18px, or < 14px bold)     | 4.5:1                            |
| Large text (>= 18px, or >= 14px bold)  | 3:1                              |
| UI boundaries, icons, focus indicators | 3:1                              |
| Disabled elements                      | exempt, but never the only state |

All approved pairings are measured in §2.3, §2.4, §2.5 and §2.6. **If a pairing
is not in one of those tables, it has not been approved.**

### 11.2 Keyboard

Everything operable by mouse is operable by keyboard, in visual order, with no
trap except an intentional modal trap that `Esc` releases.

| Key          | Behaviour                             |
| ------------ | ------------------------------------- |
| `Tab`        | Next focusable                        |
| `Enter`      | Activate button/link, submit form     |
| `Space`      | Activate button, toggle checkbox      |
| `Esc`        | Close modal, drawer, dropdown         |
| Arrows       | Move within tabs, menus, radio groups |
| `Home`/`End` | First/last in a composite widget      |

A `<div onClick>` is not a button: no role, no focus, no keyboard activation.
Custom controls carry the matching role and state.

### 11.3 Focus

Visible on **every** interactive element:

```
focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2
```

`outline-none` without a replacement ring is a defect. The ring must clear 3:1
against both the control and the ground behind it. On the teal header, use a
white ring with a teal offset.

Focus moves into a dialog on open and returns to the trigger on close.

### 11.4 Touch targets

44 x 44 px minimum, 48px for primary actions, 8px minimum separation. Visual
size may be smaller; the hit area may not.

### 11.5 Semantics and screen readers

- Landmarks on every page: `header`, `nav`, `main`, `footer`.
- One `<h1>`; no skipped levels.
- `alt` on every image; `alt=""` for decorative.
- `aria-label` on every icon-only control.
- Form errors linked with `aria-describedby` and announced.
- Loading regions marked `aria-busy`; live updates in `aria-live` regions
  (`polite` normally, `assertive` for errors).
- Skip-to-content link as the first focusable element on the page.
- Active nav item marked `aria-current="page"`, not colour alone.

### 11.6 Reduced motion

Honour `prefers-reduced-motion`. Reduce to opacity fades; disable parallax,
marquees and float loops. Nothing flashes more than three times per second.
Auto-playing carousels can be paused.

### 11.7 Forms

Every input has a real `<label>` (never a placeholder as label), `autocomplete`,
the right `inputmode`/`type`, and a stable helper-text slot. Validation messages
are specific and actionable. See §15.1.

---

## 12. State Model

Every interactive component implements **all** of these. A component missing one
is incomplete, not "done except".

| State         | Requirement                                                                    |
| ------------- | ------------------------------------------------------------------------------ |
| **Rest**      | Token background; `shadow-sm` if raised                                        |
| **Hover**     | Tint shift only (`hover:bg-primary/90`). Never a size change on a form control |
| **Focus**     | `focus-visible` ring per §11.3. Never removed                                  |
| **Active**    | `active:scale-[0.98]` or the `-600` pressed token                              |
| **Selected**  | Background fill **and** a non-colour marker (check, `aria-current`)            |
| **Disabled**  | `opacity-50 pointer-events-none`, `aria-disabled`, flat, no shadow             |
| **Loading**   | Spinner inside, label retained, `disabled`, width locked                       |
| **Error**     | `border-error`, message below, `aria-describedby`, `aria-invalid`              |
| **Empty**     | See §15.2                                                                      |
| **Read-only** | Visually distinct from disabled; still focusable and copyable                  |

**Hover is never the only affordance.** Touch devices have no hover, and roughly
half the product's traffic is mobile.

**Loading must not collapse the label to a bare spinner.** The button changes
width and the layout jumps. Keep the text, prepend the spinner.

---

## 13. Component Standards

Every shared component documents: **anatomy, variants, sizes, spacing,
typography, states, interaction, accessibility, responsive, RTL.** A component
without all ten is not ready to be shared.

Sizes below are **target rendered pixels**. Several web primitives currently
render far larger; see §19-E5.

### 13.1 Button

- **Anatomy:** `[leading icon 16px] [label] [trailing icon 16px]`, `gap-sm`.
- **Variants:** `default` (the one primary action, **exactly one per view**),
  `secondary` (0-2), `outline`, `ghost`, `link` (navigates, never mutates),
  `destructive` (0-1, always confirms).
- **Sizes:** `sm` 36px / `px-sm`, `md` 40px / `px-md`, `lg` 48px / `px-xl`,
  `icon` 40x40.
- **Typography:** `text-base font-medium tracking-wide`.
- **Radius:** `md` (8px).
- **States:** all ten in §12.
- **Interaction:** activates on `Enter` and `Space`. Loading keeps the label and
  locks the width.
- **Accessibility:** every button has an accessible name; icon-only requires
  `aria-label`. Never `<div onClick>`.
- **Responsive:** full width on mobile inside forms and sticky bars; intrinsic
  width on desktop.
- **RTL:** leading/trailing icons swap automatically via `gap` + logical order.
  Never position an icon with `ml`/`mr`.

### 13.2 Input / Textarea

- **Anatomy:** `label` (above) / `control` / `helper or error` (below,
  reserved).
- **Sizes:** 36 / 44 / 52px. Textarea `min-h-[80px]`.
- **Padding:** `px-sm py-xs`. **Radius:** `md`.
- **Typography:** **16px minimum on mobile** - `text-md md:text-base`.
- **The 16px rule is not cosmetic.** iOS Safari zooms the viewport when a
  focused input is under 16px and does not zoom back out.
- **States:** rest, focus (ring), error (`border-error` + message), disabled,
  read-only, loading.
- **Accessibility:** real `<label>`, never a placeholder as label. Placeholders
  vanish on focus, fail contrast, and are not reliably announced.
  `autocomplete`, `inputmode`, `aria-invalid`, `aria-describedby`.
- **Responsive:** always full width in a single-column form.
- **RTL:** `text-start`; the caret and any prefix/suffix mirror. Currency and
  units use logical placement.

### 13.3 Select

Matches Input geometry: 44px at `md`, `px-sm`, `radius md`, chevron 16px. Menu
gets `shadow-md`, `radius lg`, internal scroll bounded by the Radix
available-height variable. Selected item shows a **check**, never colour alone.
Above ~8 options use a searchable combobox. Native `<select>` on mobile is
acceptable and often better.

### 13.4 Card

- **Anatomy:**
  `[media] [header: title + optional meta] [body] [footer actions]`.
- **Padding:** 16px compact, **24px default**, 32px marketing feature.
- **Gap:** `space-y-sm` (8px) in the header, `gap-md` (16px) in the body.
- **Radius:** `lg` (12px); `2xl` (20px) for marketing feature cards.
- **Border:** `border border-border`. **Shadow:** `shadow-sm` at rest.
- **A non-clickable card gets no hover state.** A hover lift promises an
  interaction that does not exist.
- **A whole-card link needs one anchor**, not an anchor per element. Use a
  stretched pseudo-element overlay so the accessible name is the title and the
  whole surface is the hit area.
- **Offer cards** keep `aspect-[4/3]` media so a grid never ragged-bottoms, and
  must show price, original value, collection window, distance, quantity left.
- **Offer cards in one carousel row are one height** (added 2026-10-29, slots
  2026-10-29, block reserve 2026-10-31). Two rules, both in mobile `OfferCard`,
  so every row it is placed in - Home, Search, Favorites - gets them without the
  caller doing anything:
  - **The text block has a fixed height**, so cards are one height before any
    layout and a taller card mounting mid-swipe cannot grow the row. One hidden
    reserve holds the block - the title line (with the favourite button's box
    beside it), the shop line, the pickup line, each in its real line's type and
    row style - so it follows the user's font size with no measuring. The real
    title, shop name and pickup line sit over it, together, from the top at
    their natural heights; a shop with no name or a card with no window or
    distance leaves its unused room once, below the pickup line and above the
    price row, never between two lines of text. (Until 2026-10-31 each line had
    its own reserve, which put an empty line between a one-line title and the
    shop name.)
  - **The title is one line**, cut with an ellipsis; the full title is on the
    offer's page (2026-11-01, owner request). The two-line reserve it replaced
    left an empty line under every one-line title.
  - **The Home mascot strip is sized by its content** (`xs` 4 vertical padding,
    no minimum height): every card in a section carries the same copy, so a row
    keeps one strip height. The 62 floor it replaced left two-line copy floating
    in empty colour (2026-11-01, owner request).
  - **The card fills the height its row gives it**, and the price row pins to
    the bottom so prices line up.
- **The collection-window line** is one line, never wrapped, never cut:
  `🕐 Today 10:47 - 16:30 • 8.8 km`. The day is the shared `pickupDay` rule
  (today / tomorrow / a date, Tunis time - the same split as Home's Pickup Today
  and Pickup Tomorrow), never a fixed "today". It follows the day while the card
  is on screen: today comes from `useTunisToday`, which changes at Tunis
  midnight and when the app returns to the foreground, so a "Tomorrow" card says
  "Today" from 00:00 with no refresh (the orders list, details and checkout read
  the same clock). The card's screen-reader label says the same day and window,
  without the emoji, which TalkBack reads as a time. The copy is kept short (one
  word for the day, no label) so it rarely shrinks; a large system font or a
  wide window shrinks the time (`adjustsFontSizeToFit`) and the distance keeps
  its size. There is no shrink floor: RN 0.87's Fabric text layout does not read
  `minimumFontScale` (lint forbids it), so fit is a copy decision, not a prop.
  The dot is its own element between window and distance, so the row's RTL
  mirroring keeps it in the middle; the distance uses `location.distanceKm` /
  `distanceMeters` ("8.8 كم" in Arabic). Guarded by `OfferCard.rowHeight`,
  `OfferCard.pickupLine` and `offerCarouselCardHeights` tests (all three
  carousels from one table) and `utils/__tests__/pickupDay.test.ts`.
- **"Price reduced"** (dynamic pricing, `.claude/work/dynamic-pricing.md`): a
  label, never a third price. Shown only when the server sends
  `priceReduced: true` (below the day's start price, on sale, not priced by
  hand); a client never works it out from the prices. One look everywhere:
  `label.medium` in `onPrimary` on a `primary` fill, radius `sm`, padding `xs`
  by 4px - the rating badge's colours. On the mobile card it is a start badge;
  on the mobile offer screen it sits in the price row after the saving pill, and
  that row wraps at large font sizes. Web shows it on the merchant's own offer
  card.
- **RTL:** media stays in flow order; badges pin with `start`/`end`, never
  `left`/`right`.

### 13.5 Dialog / Modal / Drawer

| Property | Modal              | Drawer / sheet                |
| -------- | ------------------ | ----------------------------- |
| Width    | `max-w-lg` (512px) | `max-w-sm`, full-width mobile |
| Radius   | `xl` (16px)        | `rounded-t-xl` (bottom sheet) |
| Shadow   | `shadow-xl`        | `shadow-lg`                   |
| Overlay  | `bg-black/50`      | `bg-black/50`                 |
| Padding  | `p-lg` (24px)      | `p-lg`                        |

Non-negotiable: focus moves in on open and returns to the trigger on close;
focus is trapped while open; `Esc` closes; background scroll is locked;
`role="dialog"` `aria-modal="true"` with `aria-labelledby` on the title.

**On mobile, prefer a bottom sheet.** A centred modal on a 360px screen either
overflows or shrinks below the touch-target floor, and sheets sit in the thumb
zone. **Never nest a modal inside a modal.**

### 13.6 Table

- **Header:**
  `text-sm font-semibold text-muted-foreground uppercase tracking-wider`, sticky
  on scroll.
- **Cells:** `px-sm py-xs`, `text-base`, row height 48px minimum.
- **Alignment:** numbers `text-end` with `tabular-nums`; text `text-start`.
- **Zebra striping is banned.** Use `border-b border-border` - it survives dark
  mode and prints.
- **Tables do not go to mobile.** Below `md`, render each row as a card with
  labelled fields. A horizontally scrolling table hides the columns that matter.
- **Row actions** live in an overflow menu, never three buttons per row.
- Always ship an empty state, a skeleton with the same row height, and a row
  count.
- **RTL:** column order mirrors; numeric alignment follows `text-end`, which
  flips correctly on its own.

### 13.7 Navigation

**Marketing header:** fixed, 64px, `z-30` (§19-E53), teal at rest, cream once
scrolled. Logo links to `/`. Language switcher and primary CTA always visible;
the rest collapses to a sheet below `lg`.

**Dashboard sidebar:** 256px expanded / 64px collapsed, teal ground. Active item
marked by background fill **and** `aria-current="page"`.

**Mobile bottom tabs:** 5 items maximum (Home, Search, Favorites, Orders,
Profile), 56px + safe-area inset, **icon + label always** - icon-only tabs
measurably reduce recognition. Badge counts cap at `99+`. The app's bar is an
icon-only 68px floating capsule, an owner decision (§19-E38).

All nav is keyboard-reachable in DOM order, with a skip-to-content link first.
**RTL:** the entire bar mirrors; the back chevron flips direction.

### 13.8 Tabs

40px high, `text-sm font-medium`, active gets `bg-background` + `shadow-sm`.
Real `role="tablist"` with arrow-key navigation and roving `tabindex`. Above 4
tabs, or on mobile, scroll horizontally with a gradient affordance rather than
wrapping to a second row.

**Tabs never carry destructive or primary actions**, and switching a tab must
never lose form state. **RTL:** order mirrors; arrow keys follow visual
direction.

### 13.9 Badge

20 / 24 / 28px, `px-sm py-xxs`, `radius full`,
`text-xs font-semibold uppercase tracking-wider`. Status colours come from §2.5
and **must cover both order chains**.

Badges are labels, not buttons. If it is clickable it is a chip and needs a 44px
hit area.

### 13.10 Toast / Feedback

Bottom-centre on mobile, top-right on desktop, `max-w-sm`, `shadow-lg`,
`radius lg`, `z-50`. Success auto-dismisses at 4s. **Errors do not
auto-dismiss** and carry a close button plus, where possible, a retry. Maximum
three stacked, then queue. Rendered in an `aria-live` region.

**A toast is never the only record of something important.** A failed payment
belongs on the page, not only in a message that disappears.

### 13.11 Avatar

Sizes per §5.3. Always `radius full`. Resolution `profileImage > avatar > null`,
then initials. Never an empty grey circle. `alt` is the person's name, or
`alt=""` when the name is already adjacent in text.

### 13.12 Info disclosure

For a figure or label a merchant may not understand ("pending settlement",
"available"). Added 2026-09-24 for the dashboard money cards.

- **Anatomy:** an `Info` glyph button beside the label; pressing it reveals one
  or two sentences directly below, in the flow. Pressing again hides it.
- **Why not a tooltip:** hover does not exist on the tablets and phones
  merchants run the dashboard on, and a tooltip hides the answer the moment the
  pointer moves. The disclosure works by touch, keyboard and screen reader.
- **Hit area** 44 x 44 px (§5.6) around a 14-16px glyph.
- **ARIA:** `<button aria-expanded aria-controls>` with an accessible name
  ("What is Pending?"), and the panel carries the matching `id`.
- **Copy:** caption scale (`text-sm`), muted foreground. Say what the number is
  and when it changes - never restate the label.
- **No motion requirement.** If animated, height only, and removed under
  `prefers-reduced-motion`.

### 13.13 Hand-drawn annotation (marketing)

A note written beside a word, with a hand-drawn arrow pointing at it. Draws the
eye to one link in a section (or, in the homepage hero, to the one figure the
section hangs on), the way a person would mark up a printout.

- **Anatomy:** `[annotation text]` above, `[arrow SVG]` from under the text to
  the target word, and a `[brush underline SVG]` under the word itself (a marker
  stroke, not a CSS underline). Only the word is a link; the note and arrow
  point at it and are not clickable (owner decision 2026-10-14). The word keeps
  the heading face; only the note is handwritten.
- **Variants:** by arrow (`PenArrow`): `curve` (from above, onto the word),
  `down` (stacked: phones, and notes in normal flow), `back` (beside its target,
  pointing back along the line). Marketing surfaces only; never in the
  dashboards.
- **Sizes:** text per the **Annotation** role (§3.4); arrow 40-80px wide (`down`
  40, `back` 64, `curve` 80), stroke weight 2 in viewBox units, round caps and
  joins. (This line said 2.5px while the shipped arrows drew at 2; corrected
  2026-10-14 to match them.)
- **Spacing:** sits outside the heading's flow (absolutely positioned on the
  target word), so it never changes the heading's layout or line breaks.
- **Typography:** `font-annotation` only here (§3.1).
- **Colour:** `text-brand-green` for text and stroke (`currentColor`): the
  light-surface accent, 4.65 on cream. On the dark teal ground, gold
  (`text-secondary`, 4.38) instead, per §3.4.
- **Build:** from the §13.14 primitives: `HandNote` for the note and its
  `PenArrow`, `MarkerUnderline` for the brush under the word. Never a local copy
  of their paths.
- **States:** none: the annotation is static text, with no hover or focus state.
  The word carries the link states.
- **Interaction:** at most one per section; the target word is the only link.
- **CTA note (owner decision 2026-10-21):** a page may point one note at its
  main button (a store download or the merchant sign-up), the way the homepage
  hero points "The app is free!" at its download button. One per page, only on
  the button the page exists to sell, never on secondary buttons, and it says
  something true about that button. It does not count toward §13.14's three-mark
  cap: it is guidance, not emphasis. Shipped on `/consumer` (closing store
  buttons, "L'appli est gratuite !") and `/partners` (hero kit button,
  "Marketing gratuit !").
- **Accessibility:** the target word is the focusable link with the visible
  text. The annotation and the arrow are decorative and `aria-hidden`.
- **Responsive:** below `sm` a note is never hidden. It moves into normal flow,
  on its own line: above its target with the arrow pointing down, or under it
  with `up` curling onto it (the homepage hero, the rollout map), so it cannot
  overflow a 320px viewport. Owner decision 2026-10-18: until then the hero and
  rollout-map notes were left out on phones.
- **RTL:** the arrow mirrors with `rtl:-scale-x-100`; the text does not. Arabic
  renders in Aref Ruqaa.

### 13.14 Hand-drawn marks (marketing)

A marker gesture on one word, the way a person marks up a printout: a loose
circle, an underline, a highlighter swipe, a spark burst, a pen arrow. The mark
is **emphasis**: it lands on the word the section's message hangs on. Nothing
else may carry it. A mark on a word that does not matter is decoration, and §1.2
removes decoration.

Built from `apps/web/src/components/handdrawn/`. Never redraw a path locally.

| Primitive         | Gesture                                                | Ink    | Play                  |
| ----------------- | ------------------------------------------------------ | ------ | --------------------- |
| `CircleMark`      | Loose loop that overshoots its start                   | stroke | draws on              |
| `MarkerUnderline` | Chisel-marker swipe under the word                     | fill   | sweeps from the start |
| `HighlighterMark` | Flat marker block behind the word                      | fill   | sweeps from the start |
| `SparkBurst`      | Five uneven rays round a gap; `rays={3}` ticks         | stroke | static                |
| `PenArrow`        | Thin pen arrow: `curve`, `down`, `back`, `up`, `ahead` | stroke | draws on              |
| `HandNote`        | §13.13 note: annotation text plus a `PenArrow`         | text   | fades in              |
| `InkHeart`        | One-stroke heart signing off a thank-you               | stroke | draws on              |
| `InkGlobe`        | Pen globe with seven gold rays (§19-E36)               | stroke | static                |
| `InkBag`          | An empty surprise bag, for the 404 (§19-E37)           | stroke | draws on              |
| `InkJar`          | The season jar, filled to a level (§19-E37)            | stroke | fill rises once       |

- **Colour:** `tone="gold"` (`text-secondary`) on the dark teal ground,
  `tone="green"` (`text-brand-green`) on cream or white. **A mark never takes
  the colour of the word it marks**: where the word on the teal ground is itself
  gold, the mark is `tone="cream"` (`text-brand-cream`, far above 3:1 on
  `primary-500`), owner decision 2026-10-15 (homepage "TROIS", `/dream`).
  `HighlighterMark` is `accent-300` behind `primary-500` text (6.41), on a light
  ground, **once per page** (§2.2); its only other tone is gold, for the Heroes
  Wall slogan (§19-E36). On the `brand-green` ground (a merchant page's closing
  band) gold measures 2.11 and fails, so a note there is `tone="cream"` too
  (§19-E37). The type system enforces this: no stroke primitive accepts pink,
  and the highlighter's tones are not stroke tones. The highlighter also sets
  its word in `primary-500`, overriding the heading: a green italic emphasis is
  3.08 on the pink.
- **Measured contrast** (WCAG 2.1, computed from the token values): gold on
  `primary-500` 4.38, `brand-green` on cream 4.65. Both clear the 3:1 that
  1.4.11 sets for non-text marks. The highlighter itself is 1.51 against cream.
  That is fine, because it is a tint behind text and not a graphical object the
  content depends on: the text on it is what must pass, and it does at 6.41.
- **Ink palette (owner decision 2026-10-21, after Odoo's annotations).** On a
  light ground, word marks take bright inks instead of `brand-green`, one per
  mark type so a page reads as one hand:

  | Mark                        | Tone       | Token          | Value     |
  | --------------------------- | ---------- | -------------- | --------- |
  | `CircleMark`                | `aqua`     | `ink-aqua`     | `#00D8C6` |
  | `MarkerUnderline`           | `sky`      | `ink-sky`      | `#1EB4FC` |
  | `MarkerUnderline dot`       | `blue`     | `ink-blue`     | `#5ABAF6` |
  | the dot after it            | `sky`      | `ink-sky`      | `#1EB4FC` |
  | `HighlighterMark` (default) | `marigold` | `ink-marigold` | `#FCB430` |

  Measured on cream / white: aqua 1.64 / 1.80, sky 2.13 / 2.34, blue 1.95 /
  2.15. Below 3:1, accepted because a word mark is decoration: `aria-hidden`,
  and it now sits **behind** the letters (circle and underline at `z-index: -1`,
  like the highlighter), so the word is never covered and nothing depends on the
  mark being seen; WCAG 1.4.11 covers graphics needed to understand the content.
  Text on the marigold highlighter is `primary-500` at 5.93. The dark teal
  ground keeps gold and cream (the inks would pass there, 4.55-5.93, but gold
  owns that ground, §2.2). Inks are for word marks only: never UI, text, icons
  or fills. The dotted underline is for a word that ends its sentence, the dot
  standing in for the full stop (homepage section 2, Heroes "join").

- **Strokes:** round caps and joins, `currentColor`. Pen weight 2 (arrows) and
  marker weight 3.5-5 (circle 4.5, sparks 3.5-4.5), in viewBox units. No
  `vector-effect: non-scaling-stroke`: browsers disagree on how it interacts
  with `pathLength` and dash arrays.
- **Anchoring:** the mark is absolutely positioned on the word's own inline box
  (`.hd-word`: `position: relative`, `display: inline`, `white-space: nowrap`).
  It scales with the type and never with the section, so it cannot drift when
  the copy reflows. Never `inline-block`, which would add a line break before
  the full stop that follows the word. Two measured rules for the geometry
  (`globals.css`):
  - **Offsets in `em` from the box's vertical middle (`top: calc(50% ± …em)`),
    never a share of its height.** The box is sized by the first font in the
    stack, not by the glyphs drawn. It is 1.11em for Comfortaa, 1.25em for
    Quicksand and 2.11em for Noto Sans Arabic, so share-based marks came out
    twice as tall in Arabic. The baseline sits 0.32-0.375em below the middle in
    all three.
  - **Explicit `width` and `height`, never opposing insets.** An absolutely
    positioned `<svg>` is a replaced element. CSS 2.1 §10.6.5 ignores `bottom`
    (and the end inset) and sizes it from the viewBox ratio instead.
- **Layout:** word marks take no space. The loop overshoots its word by 0.12em
  either side, inside the 0.2-0.26em word space of these faces, so it clears the
  neighbouring words without moving anything. (A 0.14em margin was tried on
  2026-10-14 and withdrawn on 2026-10-15: it indented every line the circled
  word happened to open, and re-broke headings.) Text in a mark never wraps. The
  highlighter sits on `z-index: -1` inside the word's own stacking context
  (`isolation: isolate`), so it paints under the glyphs and over the section.
  Where the marked word ends a sentence, the full stop goes inside the tag, so
  the loop goes round it rather than through it. A `HandNote` placed in normal
  flow (the FAQ note, HeroesCta on phones) takes its own space like any text;
  one pinned beside or above its target (the hero note, HeroesCta from `sm`)
  takes none.
- **The heart (`InkHeart`)** is never a gesture of its own. It only signs off
  words that say thank you, right after them, as one composite gesture: a
  `HandNote`, a handwritten note, or a sentence ending in "Merci à eux !".
  Marker weight 3.5, upright, not mirrored in RTL (a heart has no direction).
  First use: the Heroes Wall, 2026-10-15.
- **The Heroes Wall goes further than this section allows**, by owner decision:
  a gold highlighter, a handwritten eyebrow, note and slogan, the globe, a mark
  on a heading over a step list, and more than three marks. Every one of those
  is §19-E36, and none of it is a precedent for another page.
- **Interaction:** every mark is `aria-hidden`, `focusable="false"`,
  `pointer-events: none` and `user-select: none`, and so is every `HandNote` and
  its arrow. Copying the heading copies the plain words. A mark is never a link
  and never inside one, except §13.13's underline on its link word.
- **Arabic notes:** Aref Ruqaa's tails hang below a `leading-none` line, so a
  note stacked above its arrow gets `rtl:pb-sm`, which keeps the arrow off the
  letters.
- **Section styles that set a font:** a section-wide rule such as
  `#faq * { font-family: … }` outranks `.font-annotation` (an id beats a class)
  and silently turns the note into body text. Exclude the face
  (`#faq *:not(.font-annotation)`). Gated by `handdrawn.spec.ts`.
- **Motion (§8.3 rule 6):** `play="load"` draws once on page load (hero only).
  `play="reveal"` draws once when the nearest `[data-revealed="true"]` ancestor
  appears: the `useScrollReveal` sections, Section 4 among them. The default is
  static. Durations come from §8.1: a page's hero mark (loop or underline) is
  `slowest` (750ms); every other draw or sweep is `slower` (500ms), the homepage
  hero note's arrow included, with `standard` easing. Arrowheads follow their
  shaft at `fast` (150ms). A note fades in at `normal` (250ms) with
  `decelerate`, the §8.2 curve for something entering. The whole block is gated
  on `(scripting: enabled) and (prefers-reduced-motion: no-preference)`. With JS
  off or reduced motion, every mark renders fully drawn and nothing animates.
- **Placement:** at most one gesture per section, where a gesture may be a
  composite: §13.13's note + underline, a pair of bursts, or Section 2's
  highlighter + underline on one phrase. The homepage hero is the one section
  with two (the headline loop and the stat note), by owner decision 2026-10-14.
  The target word is marked in **every** locale with the same rich-text tag
  (`<circled>`, `<underlined>`, `<highlighted>`). A missing tag drops the mark
  silently, so `handdrawn-tags.test.ts` gates it. It finds every tagged message
  by itself, so a new page needs no edit there.
- **Beyond the homepage (owner sign-off 2026-10-15): at most three marks in a
  page's own content**, on the hero headline and at most two sections that carry
  the page's argument. The "Join local heroes" block the marketing layout puts
  on every page carries its own §13.13 note and underline; it is site chrome and
  is not counted. A section that only restates, lists or instructs gets none. No
  mark on a heading set over a photograph, where neither ground rule applies,
  and none on task UI: forms, calculators, step lists, or the heading that
  introduces one. Pages without a scroll reveal draw only the hero
  (`play="load"`, delayed past any entrance the heading has of its own); every
  other mark there is `static`. `play="reveal"` with no `[data-revealed]`
  ancestor would stay unpainted for every visitor with JS on and motion allowed
  (it renders drawn only under reduced motion or with JS off).
- **RTL:** directional marks (circle, underline, highlighter, arrows) mirror
  with `rtl:-scale-x-100`. A right-to-left hand starts its stroke at the right,
  so the mirror is the natural direction, not a flip of it. The sweep origin
  follows automatically. `down` arrows mirror too, which only flips their
  wobble. Sparks do not mirror: they come in pairs placed by physical side, each
  aimed by its own rotation (§10.2 justification in `Section3Animated`). Arabic
  words are marked whole, so no mark ever splits a joined letter run.
- **Responsive:** a mark that would overflow the viewport or cover other text at
  some width moves into normal flow at that width (§13.13 Responsive), at the
  phone size of the annotation role (§3.4). It is never hidden: owner decision
  2026-10-18, which retired the hero note's `hidden sm:flex`. Checked at 320 /
  375 / 640 / 768 / 1280 in en / fr / ar by `tests/visual/handdrawn.spec.ts`.
  The same spec covers no sideways scroll, every mark inside the viewport, the
  hero note clear of the hero copy, and the motion, reduced-motion and no-JS
  states.

### 13.15 Hero card (marketing)

How the Heroes Wall shows a person, built to the owner's mockup (2026-10-15).
Marketing only, and only for people: never for offers, shops or figures. What
departs from the rest of this document is listed in §19-E36.

- **Anatomy:** `rounded-md` white card, `border-border`, `shadow-xs`. The photo
  runs edge to edge across the top (`aspect-[8/5]`). Under it, inside
  `px-md pb-md pt-sm`: the name (`text-lg font-bold text-primary-500`, in a
  `<bdi>`), the city after a filled 16px pin, then the two figures, each a 20px
  outline icon (leaf for bags, cloud for CO2) beside a
  `text-md font-bold tabular-nums` number over a one-line `text-sm` label. The
  two figures sit side by side and the second wraps under on a narrow card.
- **Picture:** the photo when the person chose to share it, otherwise their
  initial in `font-heading text-7xl font-bold text-primary-500` on
  `bg-primary-100`. Never an empty box (§5.3). `alt` is empty: the name is
  printed under it.
- **Rank badge:** `h-8` rounded rectangle at the photo's top start,
  `text-lg font-bold`. It alternates down the wall as the mockup does: odd ranks
  `bg-secondary` with `text-primary-900` (8.21), even ranks `bg-primary-500`
  with white (10.63). White on the gold would be 2.42, so the gold badge takes a
  dark ink. The rank is also spoken (`sr-only` "Rank n").
- **States:** not interactive, so no hover lift (§7.1). Loading draws skeleton
  cards of the same anatomy. A photo that fails to load falls back to the
  initial. The wall is 2 across below `md`, 3 at `md`, 4 at `lg`.

The mockup's hero photo (a taped, tilted print of one hero) was built and then
removed at the owner's request on 2026-10-15; the hero shows the headline and
the community totals only.

### 13.16 Ink pieces (marketing)

Hand-drawn pieces that **carry content**, where §13.14's marks carry emphasis: a
price crossed out by hand, an icon, a list tick, a taped print, a postmark.
Owner decision 2026-10-21: pages were at the three-mark cap, and more circles
would have stopped meaning anything, so the second family has its own rules
instead of raising the cap.

Built from `apps/web/src/components/handdrawn/`, same as the marks. Never redraw
a path locally.

| Primitive    | What it is                                                               | Play                |
| ------------ | ------------------------------------------------------------------------ | ------------------- |
| `PenStrike`  | Two loose pen strokes through an old price                               | draws on, or static |
| `InkIcon`    | Pen icon from a fixed set (list below)                                   | static              |
| `InkTick`    | A pen tick as a list marker; two hands, alternated by index              | draws on, or static |
| `TapedPrint` | A photo with a white border, tilted 1deg, one strip of Section 4's tape  | static              |
| `Postmark`   | Round stamp: city, postcode, country round the rim, street at the centre | static              |
| `InkGoal`    | The thing a donation goal buys, drawn as its card's art (list below)     | static              |

- **Icon set:** envelope, chat, pin, globe, trophy, wallet, store, basket,
  share, megaphone, people, chart, bolt, moneybag, handshake, leaf, bin, news,
  house. A placement that needs another object adds a drawing to `InkIcon`;
  nothing redraws one locally.
- **Goal set (`InkGoal`, 2026-12-11):** tshirt, pants, shoes, schoolbag,
  medicine: the five donation goals, one each, drawn in a 120-unit box at pen
  weight 2-3.5 like `InkBag`, from the owner-approved Humanity Mission preview.
  They are the art of the goal cards on `/humanity-mission` (`size-16`, `green`
  on cream), a placement that had no icon before: §19-E57. Static, not mirrored
  in RTL. A new goal adds its drawing here first.
- **Not counted** toward §13.14's three marks, and allowed where marks are not:
  sections that list or instruct, and step lists.
- **Never** on an input, a button, link text, a heading set over a photograph,
  or in the merchant and admin dashboards. A piece may sit inside a card that is
  a link (a city card, the featured post) because it is the card's art, not its
  label.
- **Caps:** one `PenStrike` per page; one `TapedPrint` per section; one
  `Postmark` on the whole site (`/contact`, which also lets it use a fixed SVG
  id). `InkIcon` and `InkTick` only replace an existing icon, emoji or bullet
  one for one; they never add an icon where the design had none, except the city
  cards' pin and the `/dream` "Qui y gagne" columns (§19-E41).
- **Colour:** the §13.14 tones and the same ground rules: `green` on cream or
  white, `gold` on the teal ground, `cream` where gold would sit on gold or on
  `brand-green`. One deliberate exception: the homepage audience cards, both on
  the teal ground, use gold for the merchant door and cream for the shopper
  door. The stock icons they replaced were gold and `text-white/70`; there is no
  white tone, cream is the nearest, and keeping gold on one door only keeps the
  primary door primary. In a dark theme (theme cookie only; the default is
  light) the `/locations` pin sits on the dark `--card` at about 3.5:1, above
  the 3:1 bar for non-text marks.
- **Content:** a struck price shows real figures. The `/how-to-collect` pair
  (10,00 to 5,00 TND) is the one on that step's own screenshot, captioned as an
  example from the app.
- **Size:** `PenStrike` is placed in em on its word (`.hd-svg--strike`, through
  the x-height), so it scales with the type in every locale. Icons and ticks
  take a Tailwind `size-*`.
- **Motion:** `PenStrike` and `InkTick` follow §13.14 Motion (`reveal` inside a
  `useScrollReveal` section, otherwise `static`). Icons, tape and the postmark
  never animate: icons repeat across a page, and a dozen drawings moving at once
  is noise.
- **RTL:** `PenStrike` mirrors (the hand starts at the right) and so does the
  print's and the postmark's tilt. Icons and ticks do not: none has a reading
  direction. Postmark lettering is anchored at the middle of its path, because
  Arabic lettering anchored at the start is laid out off the path and vanishes.
- **Accessibility:** every drawn piece is `aria-hidden`. The exception is
  `TapedPrint`, whose photo is content and keeps its `alt`; only its tape is
  hidden. A struck price gives screen readers the meaning in words (`sr-only`:
  "original value 10.00 TND, you pay 5.00 TND"), since no reader announces a
  strike. The postmark repeats the address printed beside it, built from the
  same message keys.
- **Responsive:** nothing is absolutely positioned outside its own word or card.
  The postmark sits in normal flow at the end of its card, so it cannot cover
  the address at 320px.

### 13.17 Switch (web)

An on / off setting that applies when saved or at once, never a choice between
two named options (use a segmented control or radio group for those). Added
2026-11-02 with the notification engine admin, as `components/ui/switch.tsx`.

- **Anatomy:** the `bg-input` track (off) or `bg-primary` (on), 36 x 20 px, a
  16px `bg-background` knob. No new value: `bg-input` is the control boundary
  §19-E4 already covers.
- **RTL:** the knob is placed by flex alignment (`justify-start` /
  `justify-end`), never a `translate-x`, so "on" is at the end in both
  directions.
- **ARIA:** `role="switch"` with `aria-checked`, named by its visible label
  (`aria-labelledby`), described by its hint.
- **States:** focus ring per §11.3; disabled per §12.
- Three hand-rolled toggles predated it (admin settings, merchant establishment,
  merchant profile leaderboard) and used `translate-x`. The merchant profile
  leaderboard toggle now uses the component (2026-12-03, `a43b4949`), labelled
  by its visible name and described by its hint, and disabled until the merchant
  has chosen once. The open-or-closed toggle of each day on the merchant
  establishment page uses the component too (2026-12-04), labelled by its day
  name. The admin settings toggle is still hand-rolled with `translate-x`; it
  moves to the component in its own change (notification engine spec, open
  questions).

### 13.18 Automatic offer cover

What an offer shows where its photo would be when it has none. Owner decision
2026-12-06, look "B - Cream and ink", picked from three on a preview page. It is
drawn by the app at render: **no image file, nothing stored** - the offer's
`images` stay empty, and nothing writes the cover into data.

- **Fallback order, one rule everywhere:** (1) the offer's own photo
  (`images[0]`, the card DTO's `image`), (2) else the shop's own photo
  (`Establishment.images[0]`, the card DTO's `establishment.image`), (3) else
  the cover. Decided once, by `offerVisual(offer, establishment)` in
  `packages/shared` (`utils/offer-visual.ts`); web and mobile never decide it
  themselves. An empty string is no photo. **A photo that fails to load shows
  the cover**, never an external placeholder and never a grey box
  (`via.placeholder.com` is gone from the app).
- **Size:** exactly the photo's box - the offer card's `aspect-[4/3]` media,
  radius 10 (mobile `OfferCard`), or the thumbnail's own square.
- **Anatomy (full, a box 120px wide and up):** centred column on the ground,
  `xs` (4) gap, `sm` (8) padding: `[icon 32] [shop name] [type label]`.
  - Ground `brand-cream` (`#F9F3F0`; mobile `base.cream[500]`).
  - Icon: a line drawing of the shop type in `brand-green` (`#017C6E`), stroke
    1.8, round caps and joins, no fill, viewBox 0 0 24 24. One path set for both
    clients, `establishmentTypeIcon(type)` in `packages/shared`, one entry per
    `EstablishmentType` (close types share one: restaurant / buffet / sushi /
    takeaway / fast food; grocery / supermarket / wholesaler; `other` is a bag).
    A type added to the enum fails `offer-visual.spec.ts` until it has an icon.
    Decorative: hidden from screen readers.
  - Shop name: Comfortaa bold 16 in `primary-500`, at most 2 lines, centred, cut
    with an ellipsis. `primary-500` on cream is far above 4.5:1. Below
    Comfortaa's 20px floor (§3.6) on purpose: the name is part of a picture, one
    short line or two, not UI text to read at length.
  - Type label: Caveat SemiBold 18 in `brand-green` (4.65:1 on cream, §2.2), one
    line. **Arabic sets it in the body face** (Noto Sans Arabic SemiBold 12),
    never Caveat (no Arabic glyphs) nor Aref Ruqaa. The label is the shop type
    in the reader's language (mobile `establishmentCategories.*`, web
    `dashboard.adminShared.establishmentTypes.*`).
- **Compact (a box under 120px wide, e.g. the 48 and 72px dashboard
  thumbnails):** the ground and the icon only, the icon at half the box. The
  name and type do not fit legibly there; the row beside the thumbnail already
  names the offer.
- **Accessibility:** the cover is one image whose accessible name is the shop
  name (web `role="img"` + `aria-label`; mobile `accessibilityRole="image"` +
  `accessibilityLabel`). Where the card around it is already one labelled
  control (mobile `OfferCard`), the cover is hidden from the reader like the
  photo it replaces.
- **RTL:** the column is centred, so nothing mirrors; text aligns centre in both
  directions. Overlays on the card (badges, logo) keep their `start` / `end`
  pins over the cover exactly as over a photo.
- **Dark theme:** the cover keeps its cream ground and ink, as a photo keeps its
  colours.
- **Never:** a stock photo, a coloured ground per type (look C, not chosen), a
  brand-teal ground (look A, not chosen), or the cover saved as the offer's
  photo.
- **Web, full size (2026-12-06):** `OfferThumbnail size="card"` draws the full
  anatomy in the offer window's card preview (§13.19): the box is
  `w-full aspect-[4/3] rounded-md`, the icon `size-8`, the name
  `font-heading text-md font-bold text-primary-500 line-clamp-2`, the type label
  `font-annotation text-lg font-semibold text-brand-green`, and in Arabic
  `rtl:font-sans rtl:text-sm` (the body face, never Aref Ruqaa).

### 13.19 Offer window (web)

The one window a merchant makes an offer in: a Surprise Bag (New and Edit, the
same window) and a manual offer. Owner decision 2026-12-06, concept F, picked
from six on a preview page: everything on one screen, the fewest moves, and
**never a sideways scroll**. Built on the shared Dialog, so §13.5's
non-negotiables (focus in and back, trap, `Esc`, scroll lock, labelled title)
hold.

- **Width:** `max-w-6xl` (1152px), a deliberate exception to §13.5's `max-w-lg`:
  a form whose three columns are its point. From `sm` it keeps `md` (16px) from
  each viewport edge (`w-[calc(100%-2rem)]`, `max-h-[calc(100dvh-2rem)]`); below
  `sm` it fills the screen with no radius, the full-height form a bottom sheet
  would be.
- **Anatomy:** header (title `text-lg`, one-line intro `text-sm`,
  `px-lg pt-md pb-sm`, `border-b`), body (`px-lg py-sm`, the only part that
  scrolls, and only down: `overflow-y-auto overflow-x-hidden`), footer
  (`border-t`, `px-lg py-sm`: the form's message or error at the start, the
  actions at the end).
- **Columns:** one below `md`, two at `md`, three at `lg` (`md:grid-cols-2`;
  from `lg` the card column is `minmax(0,16rem)` and the other two share the
  rest; `gap-md`), each `min-w-0` so no content can widen the window. Column 1
  is the offer card, which is the photo field (tap the picture), with the name
  and the text under it; column 2 the price block (§13.21); column 3 what the
  form alone asks (the week and the times; or the contents and pickup). A week
  with a number per day lists its seven days in two columns from `xl`, each day
  by its short name (the full name for screen readers). Every day name shows in
  full at 1280 and wider in en, fr and ar (`gap-xs` inside a row, `gap-x-sm`
  between the two columns); the seven day chips sit `gap-xxs` apart with no side
  padding, so a full Arabic name fits from 390 up.
- **Typed text:** what the merchant types (the name and the text, and the card's
  name and shop name) carries `dir="auto"` once there is text (`typedDir`), so a
  Latin name in the Arabic window keeps its punctuation in place and truncates
  at its own end; an empty box keeps the window's direction.
- **Sections:** `rounded-lg border border-slate-200 p-md`, `space-y-sm`, a
  `text-sm font-semibold text-slate-900` title.
- **Fit:** at 1280 x 650 (a laptop less its browser bars) the body does not
  scroll in en, fr or ar; checked with Playwright on each change to the window.
- **Loading:** the same three columns as `Skeleton` blocks while what the form
  needs is still on its way (§15.3); never a spinner or a "Loading" line.
- **RTL:** columns, sections and the stepper follow the logical order, so Arabic
  mirrors them with no direction code.

### 13.20 Quantity stepper (web)

`[−] [n] [+]`: a number moved one at a time, or typed. Used for the bags a day
and the manual offer's quantity.

- **Anatomy:** one `rounded-md border border-input` group; the buttons and the
  box share its height. `md`: 44px (`size-11` buttons, `w-12` box); `sm`: 36px
  (`size-9`, `w-10`), for the seven per-day steppers in a dense desktop column.
- **Box:** a text input with `inputMode="numeric"` that keeps digits only,
  centred, `tabular-nums`, `text-md md:text-base` (§13.2). **Never
  `type="number"`**: no spin arrows, no wheel changes.
- **Buttons:** lucide `Minus` / `Plus` at 16px, `bg-slate-50`, named by the
  caller ("One bag fewer on Monday"); a button at its bound is disabled (§12).
  The bounds are the form's own validation, never new ones.
- **RTL:** − at the start, + at the end, by flex order alone: Arabic shows − on
  the right with no direction code.

### 13.21 Price block (web)

How both offer forms take a price: the original value, a discount chip, and what
the customer pays, worked out.

- **Chips:** `DISCOUNT_CHIPS`, every ten points from
  `OFFER_DISCOUNT_PERCENT.min` to `.max` (40 to 90), in one row
  (`grid grid-cols-6 gap-xs`). Each is a
  `h-9 rounded-full border text-xs font-semibold` toggle with `aria-pressed`: at
  rest `border-input bg-background text-slate-700`, picked
  `border-primary bg-primary text-primary-foreground`.
- **Customer pays:** a `rounded-lg bg-primary-50 p-sm` panel, the amount
  `text-xl font-bold text-brand-green tabular-nums`, the saving beside it in
  `text-xs text-slate-600`. Amounts to the millime, as every offer sends them.
- **A stored price no chip gives** (a Surprise Bag priced before the chips) is
  shown and sent exactly as stored, with no chip picked and a line saying so,
  until the merchant picks one. The form never changes a price by itself.
- **Under it:** what the form adds (the value promise, the price guidance, and
  on a Surprise Bag the dynamic pricing switch with its five levels).

### 13.22 Follow shop button (mobile)

Following a shop is what makes someone hear "Price reduced" for its bags
(`.claude/work/dynamic-pricing.md`, owner 2026-12-07). `FollowShopButton`, one
component in two places: the offer screen's top bar beside the heart, and a row
under the header of the map's shop sheet.

- **Anatomy:** the `Button` atom, `tertiary`, `md`, a 16px storefront icon
  (filled in `primary` once followed) and the label "Follow shop" / "Following".
  Hit area grown to 44. No new value.
- **Behaviour:** a switch that practically cannot fail (§14, performance "Answer
  at once"): flips on the tap, saves behind, rolls back with a toast on failure;
  disabled only while its save runs; no spinner. Signed out and offline behave
  as the heart does. The first follow offers the notification consent sheet,
  under the same rules as a first saved offer.
- **Accessibility:** a label naming the shop, a hint, and `selected` when
  followed, in en / fr / ar; logical start/end only.

---

## 14. UX Standards

**Every new screen must be evaluated against all fifteen points before it is
considered complete.** This is the design brief, not a retrospective checklist.

| #   | Criterion                 | The question to answer                                                        |
| --- | ------------------------- | ----------------------------------------------------------------------------- |
| 1   | **Information hierarchy** | What is the one thing the user must see first? Is it the most prominent?      |
| 2   | **Primary action**        | Is there exactly one, and is it unmistakable?                                 |
| 3   | **Secondary actions**     | Are they clearly subordinate and not competing for the same visual weight?    |
| 4   | **Cognitive load**        | How many decisions does this screen ask for at once? Can any be deferred?     |
| 5   | **Content density**       | Right for the context? Dense for merchant tools, generous for consumer flows. |
| 6   | **Navigation clarity**    | Can the user tell where they are, how they got here, and how to leave?        |
| 7   | **Error prevention**      | Can the mistake be made impossible rather than reported after the fact?       |
| 8   | **Feedback**              | Does every action confirm within 100ms that it was received?                  |
| 9   | **Loading state**         | Shipped, and matching the final layout?                                       |
| 10  | **Empty state**           | Shipped, and does it distinguish the three empties (§15.2)?                   |
| 11  | **Error state**           | Shipped, translated, actionable, with a route forward?                        |
| 12  | **Success state**         | Proportional to the stakes, and does it carry the next action?                |
| 13  | **Accessibility**         | §11 in full, measured not assumed.                                            |
| 14  | **Mobile usability**      | Verified at 360px, primary action in the thumb zone.                          |
| 15  | **RTL behaviour**         | Verified in Arabic, not inferred from the class names.                        |

### 14.1 Content hierarchy

Every screen answers, in this order: **what is this, what can I do, what
happened.** If a user has to read the third thing to understand the first, the
hierarchy is wrong.

Rank by: size, then weight, then colour, then position, then space. Reach for
size and weight before colour - colour is the weakest hierarchy signal and the
one that fails for colour-blind users and in greyscale print.

**One primary action per view.** If two things look equally important, neither
is. Secondary actions drop to `outline` or `ghost`; tertiary actions move into
an overflow menu.

### 14.2 Interaction patterns

Predictable beats clever. These are the product's fixed conventions:

| Intent              | Pattern                                                     |
| ------------------- | ----------------------------------------------------------- |
| Navigate            | Link. Never a button that navigates                         |
| Mutate              | Button. Never a link that mutates                           |
| Choose one of few   | Radio group or segmented control                            |
| Choose one of many  | Select, or combobox above ~8 options                        |
| Choose several      | Checkboxes; chips when the set is small and visual          |
| Confirm destruction | Dialog naming the exact object, with the verb on the button |
| Reveal detail       | Drawer on desktop, bottom sheet on mobile                   |
| Explain a figure    | Info disclosure (§13.12). Never a hover-only tooltip        |
| Filter a list       | Inline sidebar on desktop, sheet with Apply on mobile       |
| Bulk action         | Selection mode with a persistent action bar                 |

Destructive confirmations never use "Are you sure?" with OK/Cancel. Name the
object and put the verb on the button: "Delete 3 offers" / "Keep them".

---

## 15. UX Rules by State

### 15.1 Forms

One column, always. Multi-column forms double completion errors and break at
360px.

Label above the field. Mark the **required** fields, not the optional ones,
unless most are optional. Group related fields with 16px inside a group and 32px
between groups.

**Validate on blur; re-validate on change once a field has errored.** Validating
every keystroke from empty tells users they are wrong before they have finished
being right.

Errors sit beneath the field, in `text-error`, prefixed with an icon, and say
what to do: "Password needs at least 8 characters", not "Invalid input". Reserve
the helper line so the layout does not shift when it appears.

On submit: disable the button, spinner inline, label retained. On failure keep
every value the user typed, move focus to the first error, and summarise at the
top if more than three fields failed.

### 15.2 Empty states

Four parts: icon, heading, one line of subtext, and a CTA where an action
exists.

```tsx
<div className='flex flex-col items-center justify-center py-2xl gap-sm text-center'>
  <Icon className='size-12 text-muted-foreground' />
  <h3 className='text-md font-semibold'>No offers nearby yet</h3>
  <p className='text-sm text-muted-foreground max-w-xs'>
    Try widening your search radius, or check back this evening when shops post
    what is left.
  </p>
  <Button>Widen search</Button>
</div>
```

**Distinguish the three empties** - they are different problems with different
fixes: **nothing yet** (onboard them), **nothing matched** (relax the filter),
**nothing left** (come back later).

### 15.3 Loading states

| Duration   | Treatment                                       |
| ---------- | ----------------------------------------------- |
| < 300ms    | Nothing. A flashed spinner is worse than a wait |
| 300ms - 3s | Skeleton matching the final layout exactly      |
| > 3s       | Skeleton plus progress or a reassuring message  |
| Background | Inline indicator, never block the screen        |

Skeletons must match real content dimensions or the page jumps when data lands,
which is CLS. Never replace a populated list with a full-page spinner on
refetch: keep the stale data and mark it `aria-busy`.

Optimistic updates are for actions that practically cannot fail (favourite),
**never for payments**.

### 15.4 Error states

| Scope   | Treatment                                         |
| ------- | ------------------------------------------------- |
| Field   | Inline, beneath the field                         |
| Form    | Summary at top, focus moved to first error        |
| Section | Inline block with retry; rest of page still works |
| Page    | Full error state with retry and a way out         |
| Network | Persistent banner, auto-retry with backoff        |

State what happened, why if known, and what to do next. Always offer a route
forward. Never blame the user. Never dead-end. Never show technical text.

### 15.5 Success states

Confirm proportionally to the stakes. A favourite gets an icon change. A saved
setting gets a toast. **A completed order gets a full screen** with the pickup
code, address and collection window, because that is the screen the user will
reopen at the shop.

Success states carry the next action, not just a tick.

### 15.6 Unsaved changes (web)

Added 2026-11-02 with the notification engine admin. A form is **dirty** when
what it would send differs from what is saved (text compared trimmed). A clean
form never asks anything; a save makes it clean.

Leaving a dirty form asks first, naming what would be lost, with the verb on the
button (§14.2). The losing choice is the `destructive` button (a red fill, never
red text: §2.3); the safe one is `outline` and takes focus, so Enter keeps the
work. There is no "Are you sure?" and no OK / Cancel.

| How the user leaves                                       | What asks                                                                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Closing a dialog (Esc, overlay, X, Cancel)                | The dialog stays open; its footer becomes the confirmation. Never a modal on a modal (§13.5) |
| A link, a router call, the language switcher, signing out | A modal: "Leave without saving [the object]?", **Keep editing** / **Discard and leave**      |
| Reload, closing the tab, leaving the site                 | The browser's own `beforeunload` prompt (its text cannot be set)                             |
| The browser's Back / Forward inside the app               | The same modal where the browser can cancel the step (Chromium); elsewhere nothing: §19-E52  |

Esc on the dialog's confirmation means "keep editing". While a save is in flight
nothing closes and the dialog's close button is disabled (§12), so the save's
answer is never lost with the form. Once the user chooses to leave, the guard
stands down until the page has gone, so the browser never asks a second time (a
sign-out ends in a full page load); a Back / Forward that lands on the same page
with the form still dirty holds it again. A form saved or undone while the
question is open lets the navigation go ahead (nothing is lost any more); a form
that leaves the page takes the question with it, so the page never moves without
an answer.

Built once: the store in `apps/web/src/lib/unsaved-changes.ts` and the prompt,
`<UnsavedChangesGuard when what>`, in `components/unsaved-changes-guard.tsx`.
`useRouter` from `@/i18n/routing` runs push, replace, back and forward through
it; `useAuth().logout` (the only sign-out) and both language switchers ask
through it; a dirty guard holds link clicks before Next.js sees them, and the
browser's Back / Forward to another page through the Navigation API's `navigate`
event.

---

## 16. Marketplace UX Rules

Product-specific rules encoding the domain model in `CLAUDE.md`. Getting these
wrong costs money or trust.

**Merchants.** The dashboard is a work tool used in a busy kitchen, often
one-handed. Density over decoration. Today's orders are the landing view. New
order alerts are sound + badge + persistent list entry, never a toast alone.
Show the **merchant's own take (81%)**, never only the customer price; never
surface platform margin, driver fee or the donation split as a deduction from
them.

**Listings.** Photograph first, with a category fallback, never a blank grey
box. Always show price, original value, collection window, distance, quantity
left. Show discount as both a percentage and an absolute TND saving. **Never
invent scarcity** - "3 left" renders only when three are left. Allergens are
never behind a tap; that is a safety issue, not a filter preference. Sold out
stays visible and greyed with a "notify me".

**Mystery bags.** The surprise is the product; uncertainty about whether it is
worth it is not. Always state the guaranteed value floor and the category, and
what is never included. A mystery bag never hides an allergen disclosure.

**Checkout.** Show `subtotal + deliveryFee` before payment; **no fee ever
appears first on the confirmation screen**. Pickup means the delivery-fee line
is absent, not "0.00 TND". Delivery has no distance limit: the fee grows with
the distance (`calculateDeliveryFee`), so until the distance from the shop to
the delivery point is known the fee and the total read "Calculating…" and the
order cannot be confirmed - never the cheapest band, never zero, shown as if it
were the price. The delivery point is the customer's: GPS only pre-fills it, the
map is there at once and can always be moved by hand, and a refused or failed
location says so with the action that fixes it - never "locating" forever.
Handle success, failure, timeout and duplicate webhook distinctly. On the mobile
online-payment path the user leaves to an external browser: tell them they will
return, then poll and show progress. Never auto-retry a payment without asking.

**Pickup.** The code is the largest element on screen, `font-mono`, legible at
arm's length at full brightness. Show the window as a **countdown**
(`expiresAt = offer.availableUntil + 30 min`). Address, map and call are one tap
away. The screen works offline once loaded - shop wifi is unreliable. Warn
before expiry, not after.

**Rewards.** State points in what they buy. "Save a Bag" is +10;
`totalBagsSaved` and `totalOrdersCount` are different numbers and must never be
labelled interchangeably. Never expire points silently. The charity donation
(0.95% of subtotal, from platform margin) is a shared achievement, and the
current goal in the `TSHIRTS -> PANTS -> SHOES -> CHILDREN_STUDIES -> MEDICINE`
rotation is named explicitly - vague "we donate a portion" reads as
greenwashing.

**Referrals.** State both sides of the reward before the share. Show status
honestly: sent, signed up, first order completed. Never spam contacts, never
auto-send, never require contact-list access to share a link.

---

## 17. Visual Quality Rules

### Every screen must have

- **Clear hierarchy** - one primary action, an obvious entry point for the eye.
- **Intentional whitespace** - space is a design element, not leftover.
- **Consistent alignment** - everything on a shared grid; no optical drift.
- **Limited visual noise** - every element earns its place.
- **Consistent component language** - the same thing looks the same everywhere.
- **Predictable interaction** - §14.2 conventions, no bespoke gestures.
- **A strong primary action** - unmistakable without reading.
- **Appropriate content density** - dense for merchant tools, generous for
  consumer flows.

### Never

- Arbitrary colours - no raw hex, no `bg-[#...]`, no near-misses.
- Arbitrary spacing - no `p-[13px]`, no off-grid values.
- Random border radii - `rounded-[7px]` is a defect.
- Excessive shadows - more than two stacked layers is unreadable.
- Excessive gradients - flat grounds; gradients only where they carry meaning.
- Unnecessary glass effects - §7.5.
- Decorative elements without purpose - §1.3.
- Inconsistent icon sizes - the fixed set in §5.2.
- Visually competing primary actions - if two look equal, neither is primary.
- Generic dashboard cards without hierarchy - a grid of identical stat tiles
  with no ranking is a data dump, not a dashboard. Lead with the number that
  drives a decision.
- More than two emphasis colours in one view.
- `h-screen` on a dashboard shell - `fixed inset-0`.
- A table on mobile - cards.
- Placeholder-as-label.
- The em dash.

---

## 18. Pre-Completion Self-Review

**Mandatory before reporting any UI work complete.** Run it as a separate pass
with a different brief - re-reading your own diff confirms the intent you
already had. Do not grade the work; list what is missing.

### Visual

- [ ] Spacing values come from §4; no arbitrary values
- [ ] Type sizes and roles come from §3.2 / §3.4
- [ ] Alignment consistent; nothing optically drifting
- [ ] Hierarchy clear; one primary action
- [ ] Colours are tokens; zero raw hex
- [ ] Contrast verified against §2.3 / §2.4 / §2.6 - **measured, not assumed**
- [ ] Radius from §6.1; nested radii decrease inward
- [ ] Elevation from §7; no shadow on flat sections or disabled controls

### UX

- [ ] Task is clear without instructions
- [ ] Interaction follows a §14.2 convention
- [ ] Feedback within 100ms of every action
- [ ] Loading state exists and matches final dimensions
- [ ] Error state exists, is translated and actionable
- [ ] Empty state exists and names which of the three empties it is
- [ ] Success state carries the next action

### Engineering

- [ ] Shared components reused; nothing re-implemented locally
- [ ] No duplicate component introduced
- [ ] No arbitrary colours
- [ ] No arbitrary spacing unless justified in §19
- [ ] No unnecessary CSS; no dead utility classes
- [ ] Responsive behaviour per §9.2, not just breakpoint prefixes
- [ ] No new allocations in render; memoised children get stable props
- [ ] `staleTime` set on every query
- [ ] Only `transform`/`opacity` animated
- [ ] Images have explicit dimensions

### Accessibility

- [ ] Fully keyboard operable, in visual order
- [ ] Visible focus ring on every interactive element; no bare `outline-none`
- [ ] Every control has an accessible name
- [ ] Contrast measured, both themes
- [ ] Touch targets >= 44px with >= 8px separation
- [ ] Semantic HTML; landmarks; one `<h1>`; no skipped levels
- [ ] Nothing communicated by colour alone
- [ ] `prefers-reduced-motion` honoured

### Localization

- [ ] Verified in **English**
- [ ] Verified in **French** - layout tolerates ~30% longer strings
- [ ] Verified in **Arabic** - actually rendered, not inferred
- [ ] **RTL** verified; logical properties throughout; physical values justified
- [ ] Keys added to all three locales plus namespace arrays, same commit
- [ ] Currency as TND via the shared formatter

### Domain coverage

- [ ] **Both** order chains handled (pickup and delivery), every terminal state
- [ ] All four `authProvider` values considered where auth is touched
- [ ] `isEmailVerified`, `status`, `role` variants considered
- [ ] Payment success / failure / timeout / duplicate-webhook handled
- [ ] `establishmentId` handled as string **or** populated object
- [ ] Profile image resolved `profileImage > avatar > null`

---

## 19. Known Exceptions and Decisions

**Every intentional deviation lives here. Nothing is hidden.** An undocumented
deviation is a defect. Entries are append-only: when a decision is reversed,
append the reversal with its reason rather than editing the original.

### Status legend

`OPEN` - live defect, fix pending. `ACCEPTED` - deliberate, permanent.
`UNRESOLVED` - needs a human decision. `PLANNED` - agreed, scheduled.

---

**E1. Dark mode does not render.** `RESOLVED 2026-08-24` `globals.css` hardcoded
`body { @apply bg-white text-gray-900 }` and shipped a `.dark` block
byte-identical to `:root`, so `text-primary` measured 1.84:1. Fixed: body now
uses `bg-background text-foreground`, and seven `.dark` tokens were repointed at
the §2.6 ramp (`--primary`, `--primary-foreground`, `--accent`,
`--accent-foreground`, `--destructive`, `--destructive-foreground`, `--ring`).
`:root` was left untouched, and every value was confirmed in the compiled
bundle.

**Light mode closed 2026-09-01.** `--accent-foreground` was white on coral =
**3.38**, an AA failure on `Button variant="ghost"` hover. It is now dark ink
(`180 100% 3%`) = **5.76**, which is what §2.4 had approved all along; the CSS
was the thing out of step (§21-C8). The coral fill is unchanged, so the brand
accent still reads as coral for icons, borders and indicators.

One site did not follow from the token: the merchant establishment save button
hardcoded `text-white` on `bg-accent` rather than using
`text-accent-foreground`, so it had to be changed with it. Its
`hover:bg-accent/90` sits on a **dark** card, so the hover darkens and measures
5.04.

`bg-accent` on the establishment avatar chip keeps `text-white`: at 20px bold it
is large text and passes at 3.38 against the 3:1 threshold. Recorded so the
deviation is deliberate rather than missed.

**E2. `destructive` has no compliant foreground.** `RESOLVED 2026-09-01` _Dark
mode was fixed 2026-08-24_ - `--destructive` is now `error-300` with dark ink
(6.54). **Light mode is now fixed too, by option (b).** White on
`destructive #EF4343` was 3.78 (failed); the fill was darkened to the `error`
red `#D32F2F` (`0 65.1% 50.6%`), where white measures **4.98** - the value §2.4
already approves on the `error` row. Option (a), dark ink on the old red, passed
at 5.17 but a red button with dark text reads wrong.

**The recommendation named `error-600 #C62828`.** This entry used to say that
token "does not exist in this repo". **That was wrong** - it is `error[600]` in
the mobile ramp and §2.5 already cites `error-600` with a measured ratio. What
did not exist was a _web Tailwind exposure_ of it, added 2026-09-01 as
`destructive.hover` (see E31).

The resting fill is unaffected by the correction: `#D32F2F` is `error-500`, and
a 500 step is the right choice for a resting fill regardless - which is why the
measured result is 4.98 rather than the 5.62 the recommendation predicted. Both
clear AA.

Fixed in two places, because the token is redefined per route group:
`app/globals.css` and
`(merchant-onboarding)/merchant-signup/merchant-signup.css`, where the scoped
block shipped stock shadcn red (`#EF4444`, white = 3.76).

The fill change carries the **91 `text-destructive`** call sites with it, from
3.78 to 4.98 on white - darkening a fill and darkening text move the same way.

**Still open, and narrower: the hover states.** `hover:bg-destructive/90`
(`Button`) and `hover:bg-destructive/80` (`Badge`) composite the fill toward the
white page, which lightens it. White text measures **4.37** and **3.75** on
those. Both improved (from 3.40 and 3.02) and neither reaches 4.5. Fading a
filled control toward the page is the shadcn default and is the wrong direction
for a fill that has to stay dark enough to carry white text; the fix is a darker
hover step. **Fixed 2026-09-01 - see E31**, using `error-600` from the existing
ramp; the claim that the system did not define one was wrong.

**E3. `warning` and `info` have no accessible tint shade.** `ACCEPTED` Neither
ramp contains a shade reaching 4.5:1 on its own 10% tint (best: `warning-600`
2.80, `info-600` 4.15). Rather than invent hex values, both use the **solid
fill + dark ink** pattern (§2.5), which passes at 7.22 and 6.25. Revisit only if
a tinted variant becomes a hard requirement; that would need `warning` to shift
toward deep-orange, a hue change requiring brand sign-off.

**E4. `border` is 1.24:1 against white.** `RESOLVED 2026-09-01` `--input` is
split from `--border` and darkened to pass 3:1; `--border` is unchanged for
decorative dividers, cards and separators.

| Context                      | Old           | New           | Ratio on surface  |
| ---------------------------- | ------------- | ------------- | ----------------- |
| globals light on white       | `174 8% 90%`  | `174 8% 50%`  | 1.24 -> **3.65**  |
| globals dark on card         | `180 10% 15%` | `180 10% 38%` | 1.33 -> **3.25**  |
| merchant-signup light        | `170 15% 88%` | `170 15% 50%` | ~1.24 -> **3.39** |
| merchant-signup dark on card | `174 30% 20%` | `174 30% 38%` | ~1.23 -> **3.22** |

Scope: every consumer of `border-input` - Input, Select, Textarea, Button
(outline variant), the hand-rolled `bg-input` toggles and the Switch (§13.17).
Card, Separator, Dialog, Tabs and other `border-border` consumers are
unaffected.

Gated by `tests/visual/contrast.spec.ts` "input boundary meets 1.4.11", which
measures the browser's resolved `borderColor` against both the inside and
outside surfaces in all project combinations.

**E5. Tailwind numeric spacing keys are overridden.** `RESOLVED 2026-08-24` The
override of keys 0-10 is removed and replaced with the named tokens in §4.1;
Tailwind's default n x 4px scale is restored. The default `<Button>` renders
40px again and `sm` (36px) is no longer taller than `lg` (44px).

4,223 Category A/D utilities across 140 app files were remapped to the named
token rendering the identical pixel, so no layout moved; 801 kept their numeric
key because no named token matches their value exactly. Categories B and C
changed by design. 65 Button height workarounds and 12 sub-floor touch targets
were removed as part of the same migration.

Guarded going forward by `scripts/spacing-snapshot.mjs` and
`src/__tests__/design/spacing-scale.test.ts`. Full detail, including seven
unresolved visual cases, in
[`SPACING_MIGRATION_REPORT.md`](./SPACING_MIGRATION_REPORT.md).

**§4.2 now describes the code**, not a target.

**E6. Web and mobile radius scales are transposed.** `PLANNED` Web has `md` 12 /
`lg` 8; mobile has `md` 8 / `lg` 12. §6.1 adopts the mobile scale as canonical.
Web must migrate, which also means `--radius` moves from `0.5rem` to `0.75rem`
so `rounded-lg` resolves to 12px. This is a visible change to every card and
button.

The "sequence after E5" condition is **met** - E5 is resolved, so ordering no
longer gates this. What remains is approval, not evidence: **192 Playwright
baselines are committed** under `apps/web/tests/visual/__screenshots__` across
12 viewport x theme x locale combinations (156 component, 36 route), so a radius
change would show its effect on every shadcn primitive before it ships. Run
`pnpm --filter @foodwaste/web test:visual`. Measured 2026-08-31. See
`DESIGN_DECISIONS_PENDING.md` D6.

**E7. `.glass` is defined as a general dashboard utility.** `OPEN` (needs a
design decision) Re-verified 2026-08-24: **76 usages**, all merchant dashboard
cards, in the shape `class='glass rounded-2xl p-[24px] shadow-soft'` -
`impact-cards`, `analytics-page`, `inventory-page`, `campaign-side-panel`,
`leaderboard`, `esg`, `community`.

**Not actioned deliberately.** Removing `backdrop-filter` is not a refactor, it
changes what 76 cards look like, and those routes sit behind auth so no
screenshot baseline could prove the outcome. This needs a design call between
accepting the repaint cost and restyling the dashboard.
`backdrop-filter: blur(20px) saturate(140%)` in `globals.css`. Per §7.5 it is
permitted only on the fixed header and modal overlays. Current usage on
scrolling dashboard surfaces is a performance defect.

**E8. `xs` and `2xl` breakpoints have zero usages.** `ACCEPTED` Declared in
`tailwind.config.ts` but never used. `xs` (360px) is kept as the documented
floor for testing even though no utility targets it; `2xl` (1536px) is kept
because §9.2 caps content at `max-w-7xl`, so there is deliberately nothing to
change above 1280px. **Neither should be removed, and neither should be reached
for without a specific reason.**

**E9. Web marketing is white-grounded; mobile is cream-grounded.** `ACCEPTED`
Deliberate. Cream reads warmer in-hand on a phone; white reads cleaner behind
marketing photography. Web dashboards use cream via `.bg-dashboard`. Do not
harmonise without a product decision.

**E10. Mobile uses platform font faces, not Quicksand/Comfortaa.** `ACCEPTED`
`SF Pro` on iOS, `Roboto` on Android. Correct for native feel and performance;
not a divergence to fix.

**E11. Raw hex permitted only where listed.** `ACCEPTED` `opengraph-image.tsx`
(Satori does not run Tailwind) and `partner-kit` print/swatch styles (the hex
_is_ the content).

As of 2026-12-11 every other value in web `src` is a token: a Tailwind class, a
CSS variable (`var(--...)`, or `theme(...)` inside a stylesheet), or
`tokenColor` for a script that needs a colour string. What remains is listed,
file by file with its reason and its exact values, in
`apps/web/src/__tests__/design/raw-hex.ratchet.test.ts`, which fails on any
other hex in a `.ts`, `.tsx` or `.css` file (comments are not read: a contrast
note naming the colour it measured paints nothing):

- `lib/brand-colors.ts` (`BRAND_PRIMARY_HEX`, below) and `lib/status-colors.ts`
  (`success` / `error` / `warning` / `info`, the one source `tailwind.config.ts`
  spreads, read by the driver fleet map's markers).
- `components/layout/Footer.tsx`: the official Instagram and LinkedIn logos,
  drawn exactly (audit V7).
- `types/loyalty.ts`: the four tier medal colours. No token holds them on web or
  mobile; a §20 decision (tokens or not) is `OPEN`.
- `humanity-mission/page.tsx`: one coral copy, removed by that page's rewrite.

The audit's grep (`#rgb` / `#rrggbb` over `.ts`, `.tsx`, `.css`, tests,
`opengraph-image` and `partner-kit` excluded) counts 55 in 13 files on
2026-12-11, down from 88 in 22 that morning and 221 at the audit: 19 are the
listed values above, 36 are comments. Arbitrary hex classes (`bg-[#...]`): none
outside `partner-kit`.

The brand primary (`#1E4448`) is narrower still, as of 2026-12-05: code paints
it with a class or reads `--primary` (`tokenColor`), and its value is written
out only where no stylesheet reaches - the `themeColor` viewport meta, the root
`global-error.tsx` and `not-found.tsx`, the silent-refresh retry page and the
`ChunkErrorBoundary` fallback - each through `BRAND_PRIMARY_HEX`
(`lib/brand-colors.ts`). `brand-primary-literal.test.ts` holds that value to
`primary-500` and `--primary` and fails on any other copy. Since 2026-12-11 the
other colours those four pages paint are light tokens by value too
(`STANDALONE_TOKEN_COLORS`: `background`, `foreground`, `muted-foreground`,
`border`, `destructive`, `primary-foreground`), written as `hsl()` of each
token's components and held to its `:root` declaration by the ratchet test.

**E12. `font-display` and `font-playfair` are aliases.** `ACCEPTED` Both resolve
to `font-heading` (Comfortaa) so the ~58 existing dashboard usages keep working.
Deliberately pointed at the heading face so no screen gets a display font of its
own. Not for new code.

**E13. Button `sm` at 36px is below the 44px touch floor.** `ACCEPTED` Permitted
in dense desktop contexts only, and **only** with padding bringing the hit area
to 44px. Mobile currently uses 32px for button `sm`
(`spacing.ts sizing.button.sm`); aligning to 36px is deferred with E6.

**E14. Input `md` is 44px while Button `md` is 40px.** `ACCEPTED` Deliberate,
per §5.1: an input must accommodate a caret and label relationship in addition
to being a touch target.

**E15. `text-warning` / `text-secondary` banned on light grounds.** `ACCEPTED`
2.70 and 2.42 respectively - they fail even the 3:1 non-text threshold. This
constrains marketing design and is accepted as the cost of AA compliance.

**E16. 961 usages of fractional spacing keys.** `OPEN` `1.5`/`2.5`/`3.5`
(388/219/354). These were never overridden, so developers migrated toward them
to escape the integer scale as it then was. They are not wrong today. **E5 has
since been resolved, so the review this entry was waiting on is unblocked** -
many of these will read more clearly as named tokens. The count has not been
re-measured since the original pass.

**E18. The `accent` ramp diverges between web and mobile.** `OPEN` 7 of 10 steps
differ. Only `50` (`#FFF5F4`), `500` (`#F55449`) and `900` (`#751A13`) agree.
Web's ramp is a tint/shade progression from `500`; mobile's `300` (`#F04535`) is
a distinct brand coral rather than a tint. Both `accent-700` values pass AA on
the coral tint (6.83 / 5.13), so nothing is broken today, but a component ported
between platforms silently changes colour at every non-500 step. **Never quote a
non-500 accent value without naming the platform.** Unifying requires a brand
decision about whether `accent-300` is a tint or a second coral. Not actioned.

_2026-10-14:_ the web hand-drawn highlighter (§2.2, §13.14) uses web
`accent-300` as a tint behind text. That is a web-only use and does not settle
the cross-platform question, which stays open.

_Found while verifying this document against source, after
`DESIGN_AUDIT_REPORT.md` was written; recorded there as V19._

**E19. `ThemeProvider` persisted to `localStorage`.** `RESOLVED 2026-08-24` The
theme now lives in a first-party cookie (`foodwaste-theme`, `SameSite=Lax`, one
year) and is applied by a small script in `<head>` that runs before first paint,
so dark-mode users no longer get a white flash on every navigation.

The cookie is deliberately **not** read server-side: `app/[locale]/layout.tsx`
is statically generated and `next/headers` would force every route to render
dynamically. The pre-paint script achieves the same result without that cost.
See `lib/theme-script.ts`.

**E20. Mobile exports a 26-colour unconstrained palette.** `CONSTRAINED`
`harmonious` (12), `categories` (8) and `dietary` (6) are exported from
`apps/mobile/src/design-system/tokens/colors.ts` with no usage limit, against
§2.9's "at most two emphasis colours".

**Constraint, effective now:** these three groups are for **data marks and
category identity only** - chart series, category chips, dietary badges. Never a
surface, a CTA, a border, or body text. Any other use is a §20 governance event.
Pruning unused members is a follow-up, not a blocker.

**E21. Physical text alignment on `<body>` is deliberate.** `ACCEPTED` `<body>`
carries `isRTL ? 'text-right' : 'text-left'`, which looks like exactly the
physical value §10.1 bans. It is kept on purpose.

`text-align: start` is **not** equivalent for inline-level boxes: substituting
it moved every `inline-flex` child - Radix's `TabsList` among them - to the
wrong edge in Arabic. The RTL screenshot baselines caught it, it was reverted,
and it is recorded here so nobody re-attempts the swap. This is the documented
justification §10.2 requires.

**E22. Radix menus need a `DirectionProvider`.** `RESOLVED 2026-08-25` Radix
resolves reading direction from its own React context, not from the `dir`
attribute on `<html>`, and it portals menu content onto `document.body`. Without
a provider it defaulted to LTR, so Select and DropdownMenu content laid out
left-to-right inside an otherwise correct RTL page - the check indicator sat on
the opposite edge from the padding reserved for it.

Fixed by wrapping the provider tree in
`<DirectionProvider dir={locale.direction}>` (`app-providers.tsx`), threaded
from the server layout. `@radix-ui/react-direction` is now a direct pinned
dependency (1.1.2) rather than relied on transitively.

Verified in the RTL baselines at all three viewports: Select items are
right-aligned with the check on the right, the trigger chevron mirrors, and
`TabsList` reverses so the active tab is rightmost. No LTR baseline moved.

> A stale screenshot baseline made this look viewport-dependent mid-diagnosis -
> desktop appeared unfixed while mobile and tablet mirrored. Deleting the
> baselines and regenerating showed all three correct. When an RTL result looks
> inconsistent across viewports, regenerate before theorising.

_Regressed, then fixed again (2026-10-15)._ Dependency bumps gave
`@radix-ui/react-tabs` its own `react-direction` 1.1.5, and
`react-dropdown-menu` (through `react-menu` and `react-roving-focus`) its own
1.1.4, beside the app's pinned 1.1.2. Each copy is a separate React context, so
Tabs and dropdown menus stopped seeing the provider and laid out left-to-right
in Arabic, while Select, still on 1.1.2, stayed correct. The only thing that
failed was the Arabic `tabs` screenshot. A root `pnpm.overrides` entry now holds
one version (1.1.5) for the whole tree, with the app's direct dependency
matching it. `providers/__tests__/direction.test.tsx` renders Tabs under the
provider in both directions, and fails if any Radix package resolves a second
copy.

**E23. Migrated mobile files mix spacing tokens with raw on-scale literals.**
`OPEN` MD1 converted every raw `12` and `20` in a padding, margin or gap
position to `sp[3]` / `sp[5]` - 323 sites across 86 files. It did **not** touch
the 817 literals that were already on the scale, because that was outside the
approved scope.

The visible consequence is that a migrated `StyleSheet` now reads:

```ts
marginHorizontal: 16,      // still a raw literal
marginBottom: sp[3],       // migrated
paddingHorizontal: 14,     // off-grid, deliberately untouched
```

This is worse to read than either end state, and it is recorded here rather than
hidden because it is the honest cost of a scoped migration. It is not a defect
in the values - all 86 files were proved to reproduce their originals byte for
byte under inverse substitution - only in the consistency of expression.

Clearing it is audit finding **M1** (raw values instead of tokens), which is a
separate, larger migration over the on-scale literals. Until M1 lands, prefer a
token in new code and do not "tidy" a neighbouring literal while passing
through: a mixed file is expected, and an unreviewed drive-by change to a
rendered value is not.

**E24. Two Tailwind greys remain raw in mobile, on accessibility grounds.**
`RESOLVED 2026-08-26` - light `onSurfaceVariant` moved to `neutral[700]`, and
these 37 uses followed it there (5.92, from 4.55/4.62). The foreign-grey
migration is complete and `foreignGreyPalette.test.ts` now has an empty
exception list. Original entry kept below.

~~`OPEN`~~ MD2 mapped 135 of 172 foreign slate/gray literals onto the neutral
ramp. `#64748B` (19 uses) and `#6B7280` (18) were deliberately left as raw hex.

Their nearest token is `neutral[600] #757575`. Measured against the surface each
actually sits on rather than against white:

| pair                   | today    | if migrated |
| ---------------------- | -------- | ----------- |
| `#64748B` on `#F8FAFC` | **4.55** | **4.41**    |
| `#6B7280` on `#F9FAFB` | **4.63** | **4.41**    |

Both cross below the 4.5 AA minimum for text, on six files including
`CheckoutScreen.styles.ts` and `OrderSuccessModal.tsx`. Completing the migration
would buy palette consistency with a WCAG regression on the checkout path, so it
was stopped and reported instead.

`foreignGreyPalette.test.ts` asserts these two are **still present**, not just
that the other fifteen are gone. The obvious follow-up - "we missed 37" - would
otherwise turn the suite green while pushing six screens below AA.

Clearing it needs the product decision in audit finding **M16**: which token
secondary text uses. `neutral[500]` is 2.68 and `neutral[600]` is 4.61, so there
is no value in the ramp between "fails badly" and "passes narrowly", and picking
one is a brand call rather than a mapping. The same decision governs the 17
`neutral[500]` text usages that fail AA today.

Until then: do not replace these two values while passing through, and do not
introduce them anywhere new.

**E25. Status badges keep light-only tints in mobile.** `OPEN` `CheckoutScreen`,
`CheckoutScreen.styles.ts` and `OrderCard` are theme-aware everywhere except
their status tints, which stay as hardcoded light values.

The reason is measured, not habitual: four of the eight `on*Container` /
`*Container` pairs in the token set fail WCAG AA - all four in dark, plus
warning and info in light - so migrating the tints onto the roles would make
them worse. Checkout's own `SUCCESS_TEXT` on `SUCCESS_SURFACE` is already 3.6
and fails.

> **Update 2026-08-28.** The _light_ half of that is no longer true. M18 is
> fixed for light: `onWarningContainer` moved to a new `warning[700]` (2.81 →
> 5.08) and `onInfoContainer` to a new `info[700]` (4.03 → 5.03), so all four
> light pairs now pass. Migrating these tints onto the light `*Container` roles
> would no longer make them worse.
>
> E25 stays **OPEN** anyway: all four _dark_ pairs still fail, and clearing it
> fully means adopting §2.5 on mobile (audit finding M18).
>
> **Update 2026-09-01.** The hardcoded `SUCCESS_TEXT` (`#059669`, 3.6 on
> `SUCCESS_SURFACE`) in `OrderSuccessModal` and `CheckoutScreen.styles.ts` is
> fixed: both now use `success[600]` (`#1B5E20`), giving 7.53 on `#F0FDF4` and
> 6.94 on `#D1FAE5`. The AA text failure on these two surfaces is closed; E25
> remains OPEN for the dark container pairs and the broader tint-to-solid
> migration.
>
> **Update 2026-10-28.** Checkout has left this exception: design C (§19-E44)
> rebuilt `CheckoutScreen` and `CheckoutScreen.styles.ts` on fixed light tokens,
> with no status tints and no `SUCCESS_TEXT`. E25 now covers `OrderCard`, and
> `OrderSuccessModal`'s success text.

This is the mobile face of the web finding in `.claude/rules/ui-ux.md`, and §2.5
of this document already prescribes the fix: a solid fill rather than a tint.
Clearing E25 means adopting §2.5 on mobile, which is audit finding **M18**.

Until then: do not add a new status tint, and do not migrate these onto
`*Container` roles thinking it is a cleanup.

**E26. Two mobile surfaces deliberately ignore the theme.** `OPEN`
`LeaderboardScreen` renders on a fixed dark gold-accented ground, and
`WelcomeScreen` is a full-bleed brand-primary splash with white text. Both are
intentional: in dark, `colors.primary` resolves to `primary[300]`, a light teal,
which would make the welcome splash _less_ legible rather than more.

Audit M4 listed both as "screens that never read the theme". They are not
defects, and they are recorded here so the next reader does not fix them.

They have no visual-matrix baseline yet. When they gain one they must be added
to the exemption list in `darkModeCoverage.test.ts`, which asserts that every
other baseline changes between themes.

> **Numbering note.** E17 and E18 are out of sequence, and the original E16
> (theme persistence) and E18 (mobile palette) were overwritten by a later edit
> that reused those numbers. They are restored above as E19 and E20 rather than
> renumbered, because §19 is append-only and renumbering would break every
> existing reference.

**E28. `outline` and `outlineVariant` now carry different roles in mobile.**
`RESOLVED 2026-08-28` Audit finding M17. Light `outline` was `neutral[300]`,
measuring 1.14-1.26 against the four light surfaces, where WCAG 1.4.11 wants 3.0
for a boundary that identifies a control.

It looked unaffordable because one token was doing two jobs: 60 of its 79 uses
were dividers, skeleton blocks, switch tracks and drag handles, none of which
1.4.11 governs, and darkening those would have been a redesign. Splitting them
per the Material 3 definitions the names come from made it a two-line change.

| Token            | Role                                                                                             | Light value              | On the four light surfaces |
| ---------------- | ------------------------------------------------------------------------------------------------ | ------------------------ | -------------------------- |
| `outline`        | boundaries that identify a control - text fields, OTP boxes, checkboxes, chips, bordered buttons | `neutral[600]` `#757575` | 3.97-4.41, passes 3.0      |
| `outlineVariant` | dividers, separators, decorative fills, informational container borders                          | `neutral[300]` `#E0E0E0` | 1.14-1.32, no requirement  |

`outlineVariant` took `outline`'s previous value, so all 60 moved sites render
unchanged. Dark already had this structure (600 / 700) and is untouched.

**Disabled controls use `outlineVariant`, not `outline`.** WCAG 1.4.3 exempts
inactive components, and a disabled control is meant to recede. Six `Button`
variants had to be corrected after the initial change for exactly this.

`themeContrast.test.ts` asserts light `outline` against 3.0, and asserts
`outlineVariant` stays weaker than `outline` so the split cannot collapse back
into one token.

**E29. The warning and info ramps have a 700 step; success and error do not.**
`ACCEPTED 2026-08-28` Audit finding M18. `onWarningContainer` read 2.81 on its
container and `onInfoContainer` 4.03, both under the 4.5 AA floor.

| Token          | Value     | Where it comes from                                                     |
| -------------- | --------- | ----------------------------------------------------------------------- |
| `warning[700]` | `#B84000` | HSL(21°, 100%, 36%) - the existing warning hue, darkened                |
| `info[700]`    | `#1565C0` | Material Blue 800, the next published step after `info[600]` = Blue 700 |

`info[700]` needed no derivation. `warning[700]` did: the ramp is Material
Orange and Material's own Orange ends at 900 `#E65100`, which is 3.46 on the
container and still fails. Deep Orange 900 `#BF360C` would pass at 5.11 but
jumps palette family for the sake of a published name, so the step holds hue and
saturation and drops lightness instead.

The asymmetry is deliberate. `success` and `error` light pairs already pass at
6.99 and 4.92, and adding ramp steps nothing consumes is speculation. Add them
when a measured failure asks for them.

**E27. Mobile ships light-only; dark mode is built but gated.** `OPEN`
`apps/mobile/src/design-system/providers/themeRollout.ts` exports
`DARK_MODE_ENABLED = false`. While it is false the Settings appearance control
is not rendered and `App.tsx` passes `lockToLight` to `ThemeProvider`, so the
app resolves light regardless of the system setting or any preference already
saved to AsyncStorage.

This is a **rollout gate, not a retreat**. Every part of dark mode stays in the
codebase and in CI: the dark token ramp, the themed styles across every screen,
the WCAG contrast ratchets, the light/dark difference gate, and **422** snapshot
baselines - of which the dark cells still run and still assert they differ from
their light counterparts. Turning it on is one boolean.

The reason it is closed is coverage, not a known defect. Device verification
only ever reached the four screens available without a login; Home, Search,
Favorites, Orders, Order Details, Checkout, Profile, Settings, Loyalty,
Leaderboard and the driver flow have never been rendered in dark on hardware
(§5.1 of `MOBILE_DEVICE_VERIFICATION_REPORT.md`). Both prior rounds of device
verification found a P0 or P1 on the first screen examined, so the expected
defect count on the unexamined screens is not zero.

**Closes when** the authenticated surfaces have been rendered and audited in
dark on a device, French and Arabic/RTL have been covered there, and the D5
cold-start fix (a DayNight AppCompat parent plus `values-night`, §4b of
`MOBILE_DEVICE_VERIFICATION_REPORT.md`) ships in the same change.

**E17. Visual coverage has not been performed.** `OPEN` No route has been opened
in a browser as part of authoring this document. All values are static analysis
plus computed contrast plus compiled-CSS measurement. **No claim in this
document about how a rendered screen looks has been visually verified.** A
per-route pass at 360/768/1280, in three locales and both themes, is
outstanding.

**Update 2026-08-24.** Partly superseded. All 22 public routes have now been
opened in a real browser and reviewed - see `UX_VISUAL_AUDIT.md`. The 45
authenticated routes remain unopened, so the claim still holds for those.

**Update 2026-08-31.** Further narrowed, and the earlier framing was too
absolute. A committed Playwright suite exists
(`apps/web/tests/visual/__screenshots__`, `pnpm test:visual`): **192 baselines**
over 12 viewport x theme x locale combinations - 156 component, 36 route. So
component rendering **is** under automated visual regression. What remains true
is route coverage: baselines exist for **3 routes**, not 22 and not 67.

**E30. Mobile visual and device coverage.** `ACCEPTED` E17 above is
**web-scoped** - it is about routes opened in a browser. Mobile has since
acquired coverage of its own, recorded here so this document is not read as
claiming mobile is unverified.

Web is **not** uncovered either: 192 Playwright baselines are committed under
`apps/web/tests/visual/__screenshots__` across 12 viewport x theme x locale
combinations. What E17 describes is narrower than "no coverage" - route
baselines exist for **3 routes**, so the great majority of routes still have no
image of record.

**What exists (measured 2026-08-31):**

- **422 snapshot baselines across 12 matrices**, spanning device x theme x
  locale. These capture **resolved styles, not pixels**, which is why an
  unchanged baseline is meaningful evidence that a change is inert.
- **Real-device verification** on BlueStacks, Android 9 (API 28), 720x1280 @ 240
  dpi. All 14 target screens reached, including the four driver screens via the
  real `UserRole.DRIVER` guard.
- Font scales **1.0x / 1.3x / 1.5x / 2.0x**, each by cold start - changing the
  scale on a running app truncates text without re-laying out, which reads as a
  layout regression that is not there.
- Locales **en / fr / ar (RTL)** on the verified screens.
- Contrast measured from framebuffer pixels using the darkest glyph pixel;
  single-pixel sampling reads anti-aliased edges and understates by a factor of
  four.

**What this does NOT establish:**

- **One device only.** No notch, foldable, tablet, or Android 13+ behaviour. No
  iOS device has been used at any point.
- **The backend was a mock** in every authenticated pass. Six defects across the
  passes were fixture-versus-contract drift.
- **Dark mode has never been rendered on hardware** - see E27.
- Search, Orders, Order Details and Offer Details were not inspected in fr/ar;
  Contact Support was not inspected in ar.
- Payment beyond the cash path, the order lifecycle past confirmation, and
  offline/permission-denied states were never driven.

**This is coverage, not certification.** `DESIGN_CERTIFICATION.md` does not
exist and nothing here should be read as implying it could. Full detail:
`MOBILE_LIGHT_DEVICE_VERIFICATION_REPORT.md` and
`DESIGN_SYSTEM_MIGRATION_FINAL_REPORT.md`.

**E31. Opacity hover on a filled control lightens it.** `RESOLVED 2026-09-01`

`Button variant="destructive"` used `hover:bg-destructive/90` and `Badge`
`hover:bg-destructive/80`. On a light page those composite the fill **toward the
background**, so it gets lighter exactly when the label still has to sit on it.

**Re-measured in the browser at HEAD before changing anything** - the figures
first recorded here were computed against pure white rather than the real
`--destructive-foreground` (`#FAFAFA`), so the failure was slightly worse than
written:

| State                     | Recorded     | Actually measured | Now       |
| ------------------------- | ------------ | ----------------- | --------- |
| light, Button `hover:/90` | 4.37         | **4.25**          | **5.38**  |
| light, Badge `hover:/80`  | 3.75         | **3.64**          | **5.38**  |
| dark, Badge `hover:/80`   | not recorded | **4.4x**          | **13.85** |

**The dark instance was missed entirely.** This entry only ever described light
mode. In dark the fill is light and carries dark ink, so an alpha hover darkens
it and _also_ loses contrast; the Badge's `/80` fell just under 4.5 over the
page background. Button's `/90` passed at 5.35, which is why nothing flagged it.

**Fixed with the ramp's own steps, not an invented value.**

| Scope                         | Token               | Value            | Ratio     |
| ----------------------------- | ------------------- | ---------------- | --------- |
| `:root`                       | `error-600 #C62828` | `0 66.4% 46.7%`  | **5.38**  |
| `.dark`                       | `error-100 #FFCDD2` | `354 100% 90.2%` | **13.85** |
| `.merchant-signup-theme`      | `error-600`         | same             | **5.62**  |
| `.merchant-signup-theme.dark` | `error-600`         | same             | **5.03**  |

Both hovers are now the solid `--destructive-hover`, so nothing composites and
the value does not depend on what is behind the control.

**The direction of the hover is per-theme, and that is the point.** Light mode
darkens (`500 -> 600`) because the fill carries near-white text; dark mode
lightens (`300 -> 100`) because the fill carries dark ink. A single alpha cannot
express that, which is why it failed in both themes for opposite reasons.

**`merchant-signup.css` needed its own value, and would have failed silently
without one.** Custom properties inherit, so that scope - which redefines
`--destructive` - would have taken `.dark`'s pale `error-100` against its own
near-black `#7F1D1D` fill under light text: about 1.2. It takes `error-600` in
both its blocks instead, because its arrangement is the opposite of the app's.

**Correction to two earlier entries.** §19-E2 and D1 both said
`error-600 #C62828` "does not exist in this repo". That was wrong. It exists as
`error[600]` in `apps/mobile/src/design-system/tokens/colors.ts`, and §2.5 of
this document already cites `error-600` with a measured ratio. What did not
exist was a **web Tailwind exposure** of it - now added as `destructive.hover`.
The E2 fix itself is unaffected: `#D32F2F` is `error-500` and was the right
choice for the resting fill either way.

**Verified across normal, hover, focus and disabled** by
`tests/visual/contrast.spec.ts`, in all 12 project combinations. Hover is driven
with a real pointer and polled until two consecutive reads agree - polling only
until the colour _differs_ samples the first interpolated frame of
`transition-colors` and reports a number that never ships. Focus is driven with
a real `focus()` and asserts the element actually takes focus. **Disabled is
measured but not asserted against 4.5** - 1.4.3 exempts inactive controls, so
the test asserts the real contract instead: dimmed, and `pointer-events: none`.
Mutation-checked: restoring either alpha turns the gate red at 4.25 / 3.64 /
4.4x.

**No visual drift from the fix.** `#C62828` occurs **zero** times across every
committed baseline, because no baseline renders a hover state - so the token
change could not have moved one. The 24 baselines that did change (`button.png`,
`button-focus.png` x 12) are entirely the disabled destructive button added to
the harness for this work.

**E32. The screenshot suite cannot detect a colour-token change.** `ACCEPTED`
Discovered while verifying E1 and E2: the token change shipped in the compiled
CSS, the page rendered the new colours, and all **252** visual tests passed
against baselines still holding the old ones. Two independent causes, both
structural:

1. **`maxDiffPixelRatio: 0.01` is a fraction of the whole image.** The
   highlighted option's label in `select-open-selected.png` is 775 px of a
   1280x900 shot - **0.067%**. Flipping it from near-white to near-black moves
   every one of those pixels and still lands two orders of magnitude under the
   budget.
2. **Playwright's per-pixel `threshold` defaults to 0.2 in YIQ space**, a
   squared-delta budget of `35215 x 0.2^2` = **1408.6**. `--destructive` moving
   `#EF4343` -> `#D32F2F` is a delta of **260.7**, so the comparator counts
   _zero_ changed pixels. It would need `threshold < 0.086` to see it.

Both thresholds are correct for the job they do - they absorb font hinting and
sub-pixel antialiasing across machines - so neither is being changed. The
conclusion is narrower and worth stating plainly: **an unchanged screenshot
baseline is evidence about layout, not about colour.** §19-E30's "zero drift"
results should be read that way.

The gap is covered instead by `tests/visual/contrast.spec.ts`, which reads the
computed colours the browser resolved and applies the WCAG formula to them - no
pixels, no tolerance to tune. It is mutation-checked: reverting either token
turns all four cases red with the documented ratios (3.62, 3.62, 3.78, 3.24).

**E33. `/parcless-bag` has its own pinned palette.** `ACCEPTED 2026-09-01`
Resolves D3.

The page is art-directed - a dark teal ground, a cream ground, gold, sage and
terracotta - but it was built on `bg-primary` / `text-primary`, which invert
under `.dark` while the hardcoded colours painted on them do not. Auditing all
44 of its text pairings found **25 failing in light and 40 in dark**. Most of
the dark column was that one bug, not forty separate ones.

**The ground is pinned rather than themed.** `parcless-bag.css` declares ten
`--pb-*` tokens on `.parcless-bag-theme`, scoped to the page's own `<main>`
following the `merchant-signup.css` precedent. There is no `.dark` block and
there must not be one: the page renders identically in both themes, which is the
normal treatment for an art-directed marketing page and is what keeps a fixed
foreground legible on a fixed background. Verified - the light and dark route
baselines are now **pixel-identical at all three viewports**, while `login.png`
still differs across themes, so the theme is genuinely applied and this page is
genuinely opting out.

The shared `<Header />` renders outside that element and keeps the real design
system. `--pb-*` names are used rather than overriding `--primary`, so a
component dropped onto this page still resolves the global tokens.

**Colour changes, all derived rather than chosen** - same hue and saturation,
minimum lightness move that clears the worst ground each one is painted on:

| Token            | Was       | Now       | Worst ratio      |
| ---------------- | --------- | --------- | ---------------- |
| sage             | `#7FA896` | `#9FBEB0` | 3.24 -> **4.51** |
| terracotta       | `#C05F4A` | `#AB4F3B` | 3.37 -> **4.51** |
| gold, small text | `#C4A25A` | `#C6A55F` | 4.40 -> **4.53** |
| ink on light     | `#1E4448` | `#0A1C1E` | 3.35 -> **7.23** |
| muted subtitle   | `#5A7A72` | `#527068` | 3.96 -> **4.56** |

One terracotta serves both roles - 4.51 as text on cream and 5.37 under the
white label on its own fill - so the page did not gain a second one. The ink is
not a new value either: `#0A1C1E` was already the marquee colour.

**`opacity-[0.82]` on the shared benefit body was removed.** It blended each
label toward its own card and cost every one of the five variants roughly 0.8 of
contrast; it is why the sage body measured 3.23 rather than 4.02. The five body
colours are already muted by choice, so the alpha was doing the same job twice.
Two low-alpha foregrounds were raised for the same reason: the input placeholder
0.28 -> 0.70 (1.95 -> 4.50) and the CTA note 0.35 -> 0.65 (2.48 -> 4.79).

**Three decorations are `aria-hidden` rather than claimed exempt.** The `01/02`
step watermark tops out at 2.34 even opaque, and the `&ldquo;` ornament at
2.04 - neither can meet 3:1 as text, and both are genuinely redundant (document
order and step titles; a fully legible `<blockquote>` at 14.74). The benefit and
step emoji are pictograms that paint as colour glyphs and ignore `color`
entirely, so a ratio computed from their inherited colour is meaningless. They
are taken out of the accessibility tree, which is what makes the exemption real
rather than asserted, and given an explicit colour so they stay legible if a
platform renders them monochrome.

**Non-text uses were left alone**, per the audit: the bag illustration's
gradient stops, the white/black surface tints, the gold hairline borders and the
terracotta drop shadow. The terracotta fill itself still clears 1.4.11 at 3:1
against cream.

**Gated by `tests/visual/contrast.spec.ts`**, which walks every visible text
node under the scope and asserts AA against the composited background, across 3
viewports x {light-en, dark-en, light-ar, light-fr}. **60/60 pass; 0 of 87 text
nodes fail.** A selector list was deliberately not used - the bug that started
this was structural, and a list of remembered pairings would not have caught it.
Mutation-checked: reverting sage alone turns 14 nodes red at the pre-fix ratios.

Two things that gate found in itself and are worth keeping:

- **`fixtures.ts` calls `addStyleTag` before `goto`**, so its
  animation-disabling style is destroyed by the navigation. Screenshots are
  unaffected because Playwright disables animations at capture time, but an
  `evaluate`-based check reads mid-transition values - the first run reported 40
  phantom 1.00 ratios. The parcless-bag case settles the page itself; the
  fixture is not changed here.
- **Derive against the rounded colour, not the float.** The muted subtitle was
  first set to `38.4%` lightness, which scored 4.51 as a float and **4.49** once
  the browser resolved it to an 8-bit triple.

---

**E34. Establishment category icons carry their own illustrative palette.**
`ACCEPTED 2026-09-14` The home category rail (`HomeCategoryRail`) renders eight
full-colour SVG icons whose hues are sampled from the artwork - bread crust
browns, lettuce green, a blue shopping trolley - not from the brand ramp or from
`baseColors.categories`. Their tile backgrounds and selected-state accents are
sampled from the same artwork and live in `establishmentCategoryColors` in
`design-system/tokens/colors.ts`.

This is a deliberate product decision, taken by the product owner: the rail
exists to make a sparse home screen feel populated, and monochrome icons tinted
to the teal ramp were tried first and rejected for reading as flat. Recoloured
illustrations do not work - a bread loaf in brand teal is not a bread loaf.

**Scope, so this does not spread.** These values are category identity marks
under §19-E20 and nothing else: never a surface, a CTA, a border outside the
tile, or text. The icons are never recoloured by the consumer -
`HomeCategoryRail` passes no `color` prop, and `HomeCategoryRail.test.tsx`
asserts that in both the idle and selected states, so a later "tint it to match"
change fails CI rather than silently flattening the artwork.

The tile shape introduces **no new radius**: 56px at radius `lg` (12px) from
§6.1, which is 21.4% of the side - the iOS app-icon squircle ratio.

Re-open if the icons are ever replaced with a monochrome set, at which point the
tint/accent pairs should collapse onto the brand ramp and this entry retires.

**Revised 2026-10-17: nine categories.** Pastry split out of Bakery at the
owner's request (`pastry` owns `PASTRY_SHOP`, `bakery` owns `BAKERY` only), so
each can be filtered alone. Its artwork is a cake slice in the same sticker
style; tint `#FDF0E8` (sponge) and accent `#9B2C2C` (chocolate icing, 7.53:1 on
white) are sampled from it like the others. The accent is also the selected
label colour (`HomeCategoryRail`), so the "never text" in the scope above was
already not true for any category; read it as "never body text". Note: the
Bakery accent `#C8873E` measures 3.00:1 on white, short of 4.5 for the selected
label; recorded, not changed here.

**Revised 2026-10-28: the sticker style reaches checkout (owner decision).** The
same hand-drawn style - one dark outline `#4A2026`, flat warm fills, a white
highlight on most, a soft shadow beneath - now also draws checkout's art
(§19-E44): the bag, shop, scooter, cash, card, pin and clock in
`assets/images/checkout`. The scope widens only that far: **illustrations in a
screen's hero, on choice tiles and payment rows, as the small mark beside a line
of facts (the pickup window, an address), and as the map's pin - never text,
never a button, never a surface.** Their tiles take the existing 50-step tints
(`accent`, `warning`, `success`, `primary`), so the sampled category tints above
stay category-only. Each new use asks again.

**E35. The Google sign-in button follows Google's branding, not this system.**
`ACCEPTED 2026-10-07` Mobile `GoogleSignInButton` uses the light theme of
[Google's Sign-In branding guidelines](https://developers.google.com/identity/branding-guidelines):
fill `#FFFFFF`, 1px stroke `#747775`, label `#1F1F1F`, 20px "G" logo, 12px
before the logo, 10px between logo and label, 12px after the label, label 14/20
medium. These values are Google's terms of use for its mark, not design
decisions, and live in `googleSignInButtonColors` in
`design-system/tokens/colors.ts` so the raw-colour budget stays honest.

**Why it changed.** The button used to be Google's prebuilt artwork
(`android_light_rd_ctn.svg`), in which "Continue with Google" is an outlined
path. It rendered in English in the French and Arabic apps and could not scale
with the system font. The label is now the translated `auth.continueWithGoogle`;
Google's guidelines permit and encourage localising it. The four logo paths are
kept unmodified in `google_g_logo.svg`, as the guidelines require.

**Deviations from Google's spec, all deliberate:**

- **Font.** Google specifies Google Sans, which is not licensed for this app.
  The label uses the platform face (`typography.fontFamily.primary` - Roboto on
  Android), which is the face Google's own spec used before Google Sans.
- **Height.** `sizing.button.xl` (56px) rather than Google's 40px, so it matches
  the `MorphingButton` it sits under. It is a `minHeight`, so a scaled font
  grows the button instead of clipping the label.
- **Width.** Full width with logo and label centred together, like the primary
  button above it. The guidelines allow the button to stretch.
- **Theme.** Light variant only, in both app themes. Mobile production is
  light-only (§19-E27); revisit with Google's dark variant (`#131314` /
  `#8E918F` / `#E3E3E3`) when dark mode ships.

**Scope.** These colours are for this button only - never a surface, a border or
text anywhere else.

**E36. The Heroes Wall follows the owner's mockup, not this system's limits.**
`ACCEPTED 2026-10-15` `/heroes` reproduces the owner's design ("Impact Community
Dashboard", 2026-10-15) on the owner's explicit instruction that every detail
matters, with the owner's later removals (the hero photo, its tape, sparks and
leaf, and the separate closing band with its sprig). Each departure that
remains, and what keeps it safe:

- **Leaf imagery** (§1.1): a leaf icon for bags saved, on the cards and in the
  hero totals.
- **Handwriting beyond the annotation role** (§3.1, §13.13): the eyebrow "Notre
  communauté", the "Merci à tous !" note and the slogan under the download
  button are set in `font-annotation`. The eyebrow and the slogan are real,
  readable text; the note is decoration and `aria-hidden`.
- **Gold marks on light grounds** (§2.2, §13.14): the "Merci à tous !" underline
  and heart, the globe's rays, and a gold `HighlighterMark` behind the slogan's
  last line (a second highlighter tone, added for this page only). The marks are
  decorative, so WCAG 1.4.11 does not apply to them; the text on the gold
  highlighter is `primary-500` at 4.38, set at 28px.
- **A mark on a heading that introduces a step list** (§13.14 Placement): the
  green underline under "mur" in "Rejoindre le mur", an extra the owner invited.
- **More than three marks** (§13.14 Placement): the hero carries the eyebrow
  underline and the heart; the wall the thanks note (underline and heart); the
  join section the heading underline and, under the button, the slogan's
  highlight, three ticks and the globe. All are `aria-hidden`.
  `heroes-wall-page.test.tsx` pins the count of each kind and the total, so a
  mark cannot be added or lost unnoticed, and checks that every scroll-drawn
  mark sits inside a revealed section.
- **Alternating badge colours** that encode nothing beyond rank parity (§17
  "structure is information"): kept because the mockup draws them; each fill
  takes an ink that passes (8.21 and 10.63).
- **A curved section edge** (`WaveEdge`) at the foot of the hero, where the rest
  of the site meets grounds on a straight line.

Not a precedent: another page that wants any of these needs its own owner
decision recorded here.

**E37. The homepage polish pass goes past §13.14's limits, by owner request.**
`ACCEPTED 2026-10-15` The owner asked for hand-made touches beyond the limits of
§13.14, chose concept B (tickets) for "Trois étapes" and concept B (the jar) for
"Points et prix" from drawn concepts. What departs from the system, and what
keeps it safe:

- **A third gesture in the homepage hero** (§13.14 Placement allows two): the
  note "L'appli est gratuite !" under the download button, on a new `up` arrow.
  It names the app, not the merchant offer beside it, which is a paid
  subscription. Shown at every width: on phones, where the buttons stack full
  width, it takes its own line under the download button, in flow; from `sm` it
  is pinned under the button, outside the flow (owner decision 2026-10-18,
  §3.4).
- **A fourth mark on `/consumer`**: a green circle round the "-70%" saving on
  the first quick win, a list the Placement rule would leave bare.
- **Notes on a list and a panel**: "Bientôt chez vous ?" under the city opening
  next on `/dream`'s rollout map (never in its sign-up panel), and "0 dinar de
  commission à payer" above the closing sign-up on `/marketplace-surprise-bag`.
  The merchant note claims no free price: merchants pay a subscription, and the
  19% commission is settled in food, never paid in money (owner, 2026-10-15;
  `.claude/work/commission-settlement-model.md`), which is what the note says.
  Cream on `brand-green`, where gold fails at 2.11.
- **Handwriting in place of UI on the step tickets** (§3.1, §13.13): the step
  numbers and "C'est parti !", "Réservé !", "Bon appétit !" are
  `font-annotation`. Numbers are `aria-hidden` (the `<ol role="list">` gives
  each step its place; the role keeps the list in Safari once `list-style` is
  off); the words are decoration and `aria-hidden`. The numbers are teal, not
  the concept's gold, which is 2.2 on the ticket's cream.
- **Several gestures in one section** (§13.14 Placement): the Rewards section
  carries its heading underline, two notes with arrows (`ahead`, a new variant,
  and `back`), one note without, the `InkJar` and five prize doodles. Every one
  is `aria-hidden`; the jar's figure is also given as a sentence to screen
  readers. Below `lg` the arrows are dropped, since the jar sits above.
- **A figure drawn from live data**: the jar fills to `GET /public/season`, the
  field the app reads, at most five minutes behind it (server cache). The fill
  rises over `slower` (500ms). Between seasons, while loading or on error it is
  drawn empty with its rule and no number, so it never claims progress. The
  points note reads "10 points ou plus": tiers multiply the 10 per bag.
- **Blog key figures**: each post that hangs on one figure marks it with
  `<KeyFigure>` in its MDX, rendered as the page's one `HighlighterMark` (the
  CTA loop is the only other mark). The how-to post has no such figure and none.
- **Round two** (owner request, 2026-10-15): "bientôt !" by the phone in the
  app-launch popup, drawn when it opens; an "on recrute !" sticker on `/careers`
  (a `CircleMark` round the words, `aria-hidden`, from `md`); a ring round each
  city page's first neighbourhood (the lists open with the centre); an underline
  on `/esg`'s 70% (gold, 3.27 on the stat card) and `/companies`' CO2e per bag,
  a fourth mark on each; and "fait à Tunis" in the footer, in the annotation
  face as real text (gold on teal, bold, 20px).
- **The 404's bag**: `InkBag`, a picture rather than a mark on a word, drawn on
  load like a hero mark (750ms). Its note finishes the heading's sentence.

Guarded by `page-marks.test.tsx` (each page hands its tag to a mark),
`steps-and-rewards.test.tsx` (tickets, every jar state, store buttons),
`rollout-map.test.tsx`, `handdrawn.test.tsx`, and
`tests/visual/handdrawn.spec.ts` and `section4.spec.ts` in a browser.

Not a precedent: another page that wants any of these needs its own owner
decision recorded here.

**E38. The mobile tab bar is a floating capsule, not a 56px strip.**
`ACCEPTED 2026-10-17` Owner's pick ("4 Float") from five concepts. It replaces
the scalloped icon-only bar, which broke §13.7's "icon + label always" and was
never recorded here; that part of the deviation is now closed.

- **Shape**: a white capsule 64px high (`4xl`), `radius 3xl` (24), `md` (16)
  from each screen edge and `md` above the bottom safe-area inset, with the
  `component.navigation.tabBar` shadow. It floats over content, so screens pad
  by `useFloatingTabBarInset` exactly as before, and the cream veil above it is
  unchanged.
- **Tabs**: icon (24, Ionicons, filled when active) over a `label.medium` label
  on every tab, scaled at most 1.3x and shrunk to fit (down to 0.8) rather than
  cut. Resting ink `onSurfaceVariant` (6.19 on white), active ink `primary`
  (9.67 on the cream pill it sits on) in bold.
- **Active indicator**: a `background` (cream) pill, `radius 2xl`, behind the
  active tab. Cream on white is only 1.10, so it is **not** the state carrier:
  the filled glyph, the teal ink and the bold label are, and each of them alone
  identifies the tab. The pill slides between tabs over `motion.normal` (250ms),
  as a transform on the native driver; with reduced motion it switches without
  sliding.
- **RTL**: the pill is rendered inside the focused tab, never positioned from an
  index, and the slide offset is measured from laid-out positions, not from
  `I18nManager.isRTL` (see `useActivePillSlide` in `FloatingTabBar.tsx`, and
  commit 8c6658f4 for the bug that rule exists for).
- **Labels**: the Arabic Profile tab reads "حسابي" (My account); "الملف الشخصي"
  is cut off on a 360px phone. Nine-letter labels (fr "Commandes", "Recherche",
  en "Favorites") fill a ~60px tab at 360dp and shrink slightly there.
- **Touch**: the bar's whole area (capsule and the gaps around it) takes taps,
  because the content under the solid part of the veil cannot be seen.

Why it differs from §13.7: the height. 64px of capsule plus its gaps is taller
than a 56px strip, in exchange for content showing around the bar.

**Revised 2026-10-17, same day, owner review.** The owner asked for the bar to
match the HTML concept exactly and to drop the labels. This supersedes the
Shape, Tabs and Labels bullets above:

- **Shape**: 68px high, `radius 3xl` (24), 14px from each screen edge, `sm` (8)
  above the bottom inset, 6px inner padding. 68, 14 and 6 are not tokens; they
  are the approved concept's values, recorded here as the exception.
- **Tabs are icon-only.** Icon 26 (was 24 with a label). Each tab keeps its name
  as `accessibilityLabel`, so a screen reader still announces it. This reopens
  the §13.7 "icon + label always" deviation the labelled version had closed, now
  as a recorded owner decision rather than an unrecorded one.
- **Active state** is carried by the filled glyph and the teal ink (9.67 on the
  cream pill); the pill (radius 18, inset 2px inside its tab) softens it. This
  also supersedes the Active indicator bullet above: no label, pill radius 18.
- Icon size: 26 (22 in the HTML concept, 24 in the labelled build).
- The Arabic `tabs.profile` "حسابي" stays: it is still the spoken name.

**Revised 2026-10-29, owner's request: nothing behind the bar.** The cream veil
that faded content out under the capsule is removed. This supersedes "the cream
veil above it is unchanged" in Shape and the whole Touch bullet: content stays
visible around the capsule and under it to the screen edge, and takes its own
taps there (`pointerEvents="box-none"` on the bar); only the capsule catches
touches. Guarded by `FloatingTabBar.rtl.test.tsx` ("nothing behind the
capsule").

**E39. Home offer-card strip colours.** `OPEN 2026-10-17` The mascot strip on
Home offer cards (`MASCOT_CONFIG` in `OfferCard.tsx`) has one colour per
section, used for the strip and the price. They are literals, not tokens, and
were not recorded until now. Measured with the white strip text (11px bold):

| Section  | Colour    | White text | Verdict      |
| -------- | --------- | ---------- | ------------ |
| Urgent   | `#D63850` | 4.62       | Passes       |
| Hottest  | `#D97706` | 3.19       | Fails        |
| Today    | `#16A34A` | 3.30       | Fails        |
| Tomorrow | `#6366F1` | 4.47       | Fails (just) |

Urgent changed from the `error` red `#D32F2F` to watermelon `#D63850` at the
owner's request on 2026-10-17. The lighter watermelons offered (`#F2556E` 3.33,
`#FC6C85` 2.75) were rejected on contrast. Open: the other three fail AA for
small text and need either darker steps or larger copy; that is a design call
the owner has not made yet.

**Resolved 2026-10-17, same day.** The owner chose one step darker in each
family: Hottest `#B45309` (5.02), Today `#15803D` (5.02), Tomorrow `#4F46E5`
(6.29). All four strips now pass AA for the white copy. The bag faces are drawn
in the strip colours (the Tomorrow mouth stays a lighter indigo, `#6366F1`, so
it reads against the white bag); the Tomorrow nightcap moved one step darker too
(`#3730A3` / `#4338CA`) so it stays visible on the strip. Guarded by
`OfferCard.mascotStrip.test.tsx`.

**E40. Sign-in and sign-up: brand headline over a cream sheet.**

> **Typography superseded 2026-10-28** (§3.1): the Bebas Neue headline becomes
> Comfortaa, its Arabic Noto Sans Arabic Bold. The rest of this entry stands.
> `ACCEPTED 2026-10-17` Owner's pick ("B, Food hero", revised) from five
> concepts. Both screens share `AuthHeroLayout`:

- **Hero**: the brand teal ground (`primary`) with a two-line headline in the
  onboarding's display face (Bebas Neue, `7xl` 48), white then brand gold.
  Sign-in reads "SAVE FOOD. / SAVE MONEY.", sign-up "GOOD FOOD / DESERVES
  BETTER." The headline shrinks to fit rather than wrap, as the onboarding's
  does, so French and Arabic keep the same height. No picture: the owner asked
  for the sheet to rise until only the headline shows.
- **Gold**: `#C4A25A`, the web `secondary` token (§21-C5), added to the mobile
  palette as `base.gold[500]`. 4.38:1 on teal, so used here only for
  display-size text (large text, 3:1), never for body copy.
- **Sheet**: `background` (cream), top corners `radius 3xl` (24), holding the
  form. Order: title, Google, "or with email", fields, primary button, links.
  Google moves above the form because social sign-in is where most consumer
  sign-ups come from. No drag handle: the sheet does not move, and a handle
  would promise that it does.
- **Password rules on sign-up**: the pop-up panel is replaced by a four-step bar
  and one chip per rule (12+ characters, upper case, lower case, number, symbol)
  under the field, visible before typing so the rules are known up front. The
  "no repeated characters" and "not your name or email" rules show as a chip
  only when broken. No strength word. Validity is unchanged
  (`usePasswordRules().isValid`). Chip labels are translated; the old panel
  showed them in English in every language. A broken chip rule turns the field
  red without a line of red text under it, because the chip already names the
  rule (`PASSWORD_CHIP_ERROR_TYPES`). Errors no chip covers (empty, too long, a
  character that is not allowed, a server error) still show as text.
- **Headline sizes**: the white statement is `7xl` (48), the gold line a step
  down at `5xl` (36). Each line fits itself to one line, so a long translation
  ("ÉCONOMISEZ DE L'ARGENT.") shrinks only its own line. The French sign-in line
  reads in full, rather than a bare "ÉCONOMISEZ" (owner request).
- **Arabic headline**: Bebas Neue has no Arabic letters, so Arabic falls back to
  the primary family, set `bold` (at the fallback's regular weight it read thin
  on a device) with 1.25x line height so the marks above and below the letters
  are not clipped. Same two sizes.
- **Fields**: all required, so no asterisks. Pill-shaped like the Google button
  (`radius full`), with a hairline border (`hairlineWidth`: one physical pixel
  up to a 3.75 pixel ratio, two above it) in `outline`. The owner asked for a
  lighter border: the width goes, the colour stays, because `outline` is what
  holds 3:1 against the sheet (WCAG 1.4.11). Focus (teal) and error (red)
  colours are unchanged.
- **Primary buttons are pills** (`Button` / `MorphingButton` `shape='pill'`),
  matching the fields and the Google button on this sheet. The default shape
  (`radius md`, §13.1) is unchanged everywhere else.
- **The Google button keeps its 1px `#747775` stroke** (§19-E35). Google's light
  theme requires it; the neutral theme drops the stroke but fills `#F2F2F2`,
  which nearly vanishes on the cream sheet. Thinning it would break Google's
  branding terms.

**E41. Hand-drawn round 3: two placements past §13.14 and §13.16.**
`ACCEPTED 2026-10-21` The owner picked placements from a drawn preview ("yes for
all", with one dropped: no "déjà sur Android !" note on `/consumer`). Most of
them fit the rules as written: ink icons replacing stock icons or emoji one for
one (the `/consumer` referral steps, the `/marketplace-surprise-bag` benefits
and urgency strip, the `/partners` benefits), ink ticks replacing the
`/partners` "Pourquoi TFTW" dots, a gold loop on "Tunisie" in the `/locations`
hero (that page's only mark), and a green underline on "172 kg" in the
`/partners` "Why now" section (its third mark, static). Two go past them:

- **A fourth mark on `/dream`**: a cream loop round "Tunisie" in the closing "La
  Tunisie d'abord" heading, on top of the hero loop, the problem underline and
  the rollout map's note (§19-E37). Cream, like the hero, because the word is
  white on the teal ground and gold is kept for the problem underline. Static:
  the page has no scroll reveal.
- **Icons where there were none**: gold `store`, `basket`, `globe` and `house`
  drawings head the four "Qui y gagne" columns on `/dream`, which had text only.
  Gold on `primary-500` measures 4.38, above the 3:1 for non-text marks.

Neither is a precedent: another page that wants a fourth mark or new icons asks
again.

**E42. Mobile shows one toast at a time, not three stacked.**
`ACCEPTED 2026-10-24` §13.10 holds on mobile since 2026-10-24: every toast sits
at the bottom centre (one `<Toast>` root, `ToastHost` in `utils/toast.tsx`,
clear of the floating tab bar and, on Android, of the keyboard), a success
leaves at 4 s, and an error stays until the user closes it with its close
button, a tap or a swipe. It is announced in a live region (assertive for an
error). `toastPolicy.test.ts` fails on any `Toast.show` that sets its own
placement, an error that hides by itself, or a success with its own time.

One part does not: "maximum three stacked, then queue".
`react-native-toast-message` 2.3.3 keeps a single toast in state
(`useToast.js`), so a new toast replaces the one on screen, an open error
included. Stacking would mean replacing the library. Accepted because the mobile
flows show one outcome at a time, and the rule above ("a toast is never the only
record of something important") already keeps a failed payment or order on its
screen. §13.10 sets no time for info or warning toasts, so they keep theirs (3 s
info).

**E43. Offer details: serif store name and price on a white sheet.**

> **Typography superseded 2026-10-28** (§3.1): Fraunces is retired: the store
> name is Comfortaa or Inter by role, the price `priceLarge` (Inter Bold), the
> button `button` (Inter SemiBold). The rest of this entry stands.
> `ACCEPTED 2026-10-28` Owner's pick ("C", built to the owner's reference image)
> from five concepts, with the categories moved onto the rating line. Mobile
> `OfferDetailsScreen`:

- **Hero and sheet**: the photo (290 tall, a light top scrim for the status bar
  and the round back / favourite buttons) under a white sheet with `radius 3xl`
  top corners that overlaps it by 42. No drag handle: the sheet scrolls with the
  page and does not move on its own (§19-E40's reasoning).
- **Display face**: Fraunces (§3.1) for the store name (`2xl` 24, 700,
  `primary`), the price (`4xl` 32, 700) and the reserve button (`lg` 18, 600).
  The rest is the primary family. A first use outside this screen asks again.
- **Brand green on mobile**: `#017C6E` (web `brand-green`, §2.2) added as
  `base.brandGreen[500]`, for light grounds only: the eyebrow, the fact titles
  and the save pill. White on it and it on cream both pass AA (5.11, 4.65).
- **Save pill**: brand green with white text (owner decision), not gold: gold
  stays on the dark ground (§2.2) and needs dark text on a light one.
- **Fact cards**: three cream cards (`radius lg`), icon in `primary`, a green
  title and a `n700` line, both `sm` 12 and one line each. The copy is short so
  it fits at 12 (pickup day over the slot; distance over the city; the store
  type alone) rather than taking 10px (`xs`) for UI copy. A missing distance
  shows the city alone.
- **Rating line**: star, rating, "(N reviews)", then "·" and the categories, on
  one line that wraps rather than truncates. No rating: the categories alone.
- **Footer**: the quantity stepper (a cream pill, 44 buttons) and the reserve
  button together, with the total in the button ("Reserve · 9.90 TND →") and the
  terms line under it. The reserve bottom sheet is gone: it only held the same
  stepper and terms. Not started: an outlined "Opens at" button, no stepper.
  Sold out: the disabled grey button, no stepper. `+` disables at the bags left.
- **Bags left**: a coral chip (urgency, §2.2) beside the eyebrow, whatever the
  count; the old footer turned red only under 3. Hidden at 0 and on a sold out
  footer, where "3 bags left" beside "Sold out" would contradict it.
- **Strike-through**: only with a saving to show, together with the pill.
- **Light only**: the screen takes fixed light tokens, not the theme, as mobile
  production is light-only (§19-E27). Dark mode needs its own pass here.
- **No navigator header** (fixed 2026-10-28): the round back button over the
  photo is the way back. Until then the modal group's header was still shown, a
  second bar above the photo.
- **Offer not there** (added 2026-10-28): a 404 / 410 (or a 400, a malformed id)
  shows checkout's words (§19-E44) - "This offer is no longer available" with
  "See other offers" (to Home) - even over the copy the screen already had,
  whose reserve button would lead nowhere. It is not retried; other failures are
  retried twice, then the existing "Error loading offer" with "Retry".

**E44. Checkout: the offer sheet continued, with sticker art and motion.**

> **Typography superseded 2026-10-28** (§3.1): Fraunces is retired here too, by
> the same roles as §19-E43. The rest of this entry stands.
> `ACCEPTED 2026-10-28` Owner's pick ("C alive") from five concepts and a
> side-by-side. Mobile `CheckoutScreen`:

- **Hero and sheet**: a teal-to-cream hero (170, below the status bar's inset)
  with the bag illustration and a round close button (the navigator header is
  hidden; "Cancel order" is gone: no order exists yet), under the §19-E43 white
  sheet (`radius 3xl`, overlapping by 32). The close button scrolls with the
  hero, as on offer details; Android back and the modal swipe still leave,
  except while the order is being placed (`usePreventRemove`, which also drives
  native-stack's `preventNativeDismiss` for the iOS swipe - not yet seen on a
  device): the request would finish, but the payment sheet and the move to the
  order would be lost with the screen. The map is held still then too, so the
  point in flight is the one shown. The loading skeleton carries the same close
  button.
- **What is bought, first**: the green "Your order" eyebrow, the store name in
  Fraunces (§3.1, Arabic falls back), the pickup day and window in brand green
  over "bag title × quantity", then the food price (`4xl`) with the original
  struck through and the save pill.
- **Choices as illustrated tiles**: Pickup (shop) and Delivery (scooter), 56 art
  tiles in two cards, the selected one `primary` bordered on `primary[50]` with
  a tick. Under them, the shop address and window, or the delivery map with the
  sticker pin. Payment rows name who is paid: "Cash at pickup / You pay the shop
  directly", "Cash on delivery / You pay the driver at the door", "Pay online /
  Secure Konnect page, then back here". With online payment off the one row is
  shown as chosen, with nothing to tap.
- **Footer**: the full-width Fraunces button "Confirm order · 21.80 TND →",
  always visible; the error banner sits directly above it. While the fee is
  unknown - the delivery point not found yet, or the shop without coordinates -
  the fee and the total read "Calculating…" and the button "Waiting for your
  location", or "Move the map to your door" once GPS has given up (§16).
- **Delivery point** (§16, added 2026-10-28): choosing delivery shows the map at
  once, centred on the stored location, else the shop, else Tunis. GPS (the
  platform's own permission, asked only now) only pre-fills the point; the
  user's own move sets it - a pan, or any rest more than about 11 m from where
  the map opened (iOS reports no gesture, and a zoom moves the centre) - and a
  fix that arrives after it does not move it. Once set, the point is wherever
  the map comes to rest: the pin is the point sent. Under the map one status
  line: "Getting your location..." with a spinner; refused: "Location is off.
  Move the map to your door." with "Use my location"; blocked: the same with
  "Open settings" (on Android, which cannot read "blocked" without asking, it
  stays "Open settings" until a grant changes it). No fix: "We couldn't find
  you..." with "Try again", which joins a location request still running rather
  than starting a second one (mobile rule 13); the native timeout equals the
  wait, so usually none is still running and it starts a fresh one. Location off
  for the whole Android phone (revised 2026-10-28), before the search or during
  it: "Location is turned off on this phone. Turn it on, or move the map to your
  door." with "Turn on location", which opens the phone's location page, not the
  app's. iOS cannot tell it apart from a refusal (Core Location reports it as
  denied), so there it reads as blocked, with "Open settings". Approximate
  (Android "Approximate", iOS Precise off; added 2026-10-28): the map moves near
  the user but no point is set, since it can be kilometres off - "Your location
  is approximate. Move the map to your door." with "Use precise location"
  (Android's upgrade dialog; iOS asks for temporary full accuracy, for this
  session, with the Info.plist purpose sentence - only on that tap, never on
  Home) or "Open settings" (Android after the upgrade was refused). A grant
  whose accuracy cannot be read is approximate, with no action, never precise. A
  fix looser than 100 m, or older than a minute, is approximate too, even on a
  precise grant, with no action: no prompt could tighten it. Restricted (iOS
  parental controls or a managed device; Android never answers it): "Location
  isn't available on this phone. Move the map to your door." and no action,
  since neither the prompt nor the app's settings can change it. All of these,
  and no fix, are re-checked when the app comes back (location off is also
  re-checked when the Android notification shade closes, which pauses nothing).
  The map settling where it opened is never taken as a choice. For one point,
  the address sent on a retry is the one first sent (the order's Idempotency-Key
  covers it).
- **Offer not loaded** (added 2026-10-28): a 404 / 410 - the API no longer has
  the offer (taken down) - or a 400 (a malformed id) is "This offer is no longer
  available" with "See other offers" (to Home, from either way in), no retry,
  even over the copy offer details left - but never while an order is under way:
  the success sheet and the payment page stay. A sold-out, ended, paused or
  taken-down offer still loads; checkout judges it from this open's own
  successful fetch, never the copy offer details left, and before that fetch is
  in or when it failed, confirm says "Offer details not loaded" while it is
  asked for again, joining a fetch still running. **Bags left** (revised
  2026-10-28): once that fetch is in, and again whenever it is refetched (an
  order refused fetches it at once), a stock notice sits above the button in the
  error banner's look (`error[600]` text, warning icon) and the button is
  disabled. Fewer bags than chosen: "Only 2 bags are left." with "Take the 2
  left" (Arabic dual and plural forms), which sets the quantity to what is left
  and keeps the rest of checkout - mode, point, payment - as it was. None left,
  ended, paused or taken down: the matching words ("This offer just sold
  out...", the expired words, "This offer is no longer available") with "See
  other offers" (to Home). Not shown while an order is under way. No stepper:
  the bags are chosen on offer details; here they can only come down to what is
  left. The server's reservation stays the authority (one atomic update that
  refuses more than is left). Anything else is retried twice on its own, then
  "Couldn't load this offer" with "Retry" and "Go back"; with no connection at
  all it says so at once and loads by itself when the connection returns.
  Checkout shares the offer details query: the offer shows at once from there
  and is fetched again behind it on every open, since its price, bags left and
  end time are what is agreed to.
- **Motion (§8)**, React Native `Animated` on the native driver, transform and
  opacity only: the bag drops in once on open (spring `bouncy`); a tile or
  payment row the user picks springs and its art reacts (the scooter drives on,
  the shop hops), with a light haptic, only when the choice changes - never a
  row that becomes chosen because the other way to pay was withdrawn; the shop
  card rises each time pickup is chosen, the location status line each time
  delivery is; the pin drops each time delivery is chosen and the address rises
  each time a point is set. The map itself never fades (Android). No decoration
  loops (the loading pulse and spinners are progress indicators), prices change
  instantly (§8.3 rule 5), and reduced motion turns every one off once the OS
  has answered: the setting is read asynchronously, so an entrance already
  started on the first frame is cut to its end, and one shown in place is never
  replayed.
- **Light only**, as §19-E43 (owner decision 2026-10-28): its baselines are
  exempt in `darkModeCoverage.test.ts` with that reason, and checkout and offer
  details get one dark pass together.

**E45. Driver list: a location notice under the status bar.** `OPEN 2026-10-28`
Not yet seen by the owner. Mobile `DriverOrdersListScreen`, which predates the
MD migration (emoji state icons, its own button style) and keeps that look:

- **Approximate is enough** to list orders and send the heartbeat: the pool is
  matched in kilometres. A one-line notice under the status bar, on
  `warning[50]` with a `warning[500]` bottom border and `sm` text: "Approximate
  location: orders are matched to your area, not your street." with "Use precise
  location" (Android's upgrade dialog, on the tap only) or "Open Settings" (iOS,
  where the temporary full-accuracy prompt carries checkout's purpose sentence,
  and Android after the upgrade was refused); no action when nothing can raise
  it. The text button reaches 44 through `hitSlop` `md`.
- **Restricted**: "Location required" with why, and no button - neither a prompt
  nor the app's settings can change it.
- **Location off for the whole Android phone**: with no fix yet, the waiting
  state reads "Location is off" with "Turn on location" (the phone's location
  page) instead of "GPS signal weak"; with a list on screen, the same notice as
  above says it. Cleared by the next fix, or once location is back on (the watch
  starts again then, not before).
- Everything is read again when the app comes back from the settings, and, while
  location is off, when the Android notification shade closes.

**E46. "Saved offer is back" alerts: the consent sheet, "It went fast" and the
alerts row.** `OPEN 2026-10-31` Mobile only. Consent sheet concept B (owner
pick, `.claude/work/notification-engine-favourite-back.md`). Recorded under §20:
every colour, spacing, radius and shadow is an existing token, and each size
maps to an existing one except the drag handle.

- **Consent sheet** (`FavoriteBackSheet`): a bottom sheet on `surface` over the
  `overlay.dark` scrim, top corners `radius.xl` (16),
  `shadowTokens.component.modal.sheet`, sides `lg` padding. Each promise sits in
  a `primaryContainer` circle of 40 (`sizing.avatar.md`) holding a 20 icon
  (`sizing.icon.md`); the "you're set" check is a circle of 48
  (`sizing.avatar.lg`) holding a 24 icon (`sizing.icon.lg`). Buttons are the
  `lg` Button size; the handle row keeps a 44 touch target
  (`touchTarget.minimum`).
- **Drag handle 32 x 4, `radius.full`, `outlineVariant`: the exception.** No
  size token covers a handle. 32 x 4 is Material 3's drag handle; the six older
  sheets and modals (charity donation, leaderboard privacy, prize info, discount
  claim, spot locked in, winner celebration) draw 40 x 4 and are not migrated. A
  third size is not allowed: a new sheet takes 32 x 4, and a token is added the
  first time code shares it.
- **"It went fast"** (`WentFastNotice`, OfferDetails opened from the push when
  the offer ran out of bags while open): the §2.5 coral tint, `accent[50]` with
  a 1px `accent[200]` border and `accent[700]` title and icon (5.39 on
  `accent[50]`), body in `neutral[900]` (15.04); `radius.lg`, `md` padding, `sm`
  gap, a 20 icon (`sizing.icon.md`), `cardTitle` and `body.small`.
- **Alerts row** (`OfferAlertsRow`, on a saved offer while consent is granted):
  `body.medium` semibold title in `neutral[900]`, `body.small` hint in
  `neutral[700]` (6.19 on white), a native Switch on the `neutral[300]` /
  `primary[500]` track with a `neutral[0]` thumb; the row is at least 56 tall
  (`touchTarget.large`), `md` gap and top margin.

**E47. The notification ask in context.** `OPEN 2026-10-31` Mobile only. Owner
decision (spec open question 35): the phone's notification permission is never
asked at sign-in, only from a user's tap on a card that says what the alerts are
for. One component, `NotificationAccessCard`, recorded under §20 against
existing tokens:

- `primaryContainer` ground (the `OsOffNotice` look), `radius.lg`, `md` padding,
  `3` gap; a 20 `notifications-outline` icon (`sizing.icon.md`) in `primary`;
  title `body.medium` medium, body `body.small` secondary; one full-width `lg`
  outline Button: "Allow notifications" while Android can still ask, "Open
  settings" once only the phone's settings can change it. Nothing is drawn when
  notifications are allowed, unsupported or unreadable.
- **Where**: the order success modal (pickup and delivery alike), under the
  pickup section; the driver's jobs screen, under the status bar, until allowed.
  The modal's content now scrolls when it outgrows the screen so the footer
  button stays visible.
- After a refusal in Android's dialog the card stays as it was and adds no text.

**E48. Status-bar protection on headerless screens.** `OPEN 2026-10-31` Mobile
only; not yet seen on a device. Owner finding on the OPPO CPH1937 (Android 11):
under edge-to-edge the status bar is transparent, and on a screen with no header
the content scrolled under the clock, wifi and battery icons (checkout; offer
details, light icons over "SURPRISE BAG" on the white sheet). A screen with a
header was fine: `AppHeader` paints the inset. Recorded under §20 as a system
decision, Android's "system bar protection"
(developer.android.com/develop/ui/views/layout/edge-to-edge): one atom,
`design-system/components/atoms/StatusBarProtection`, every value an existing
token or the geometry itself.

- **The band**: an absolute view over `useSafeAreaInsets().top`, full width
  (start 0, end 0, so RTL is unchanged), painted with the screen's own ground
  token: offer details and checkout their fixed `neutral[0]` sheet (light only,
  §19-E43, §19-E44), force change password the theme's `surface`. No touches, no
  screen reader focus. Rendered as the screen root's last child.
- **Over a hero** (offer details, checkout): clear at rest, so the photo and the
  teal hero still run under the bar with their round back, favourite and close
  buttons. It fades in, driven by the scroll offset on the native driver, over
  one bar height and is opaque exactly when the sheet reaches the bar's lower
  edge (sheet top - inset). No duration token: it follows the finger, it is not
  timed, and it is an opacity change only (§8.3 rules 1 and 3).
- **Icons**: switched at that same offset, through the screen's own
  react-native-screens `statusBarStyle`, once per crossing and never per frame.
  Offer details: light over the photo and its scrim, dark over the sheet.
  Checkout: dark on both sides (the hero's top is the pale `primary[200]`). Dark
  icons on a light ground, light on a dark one (`iconStyleForGround`, which
  `headerConfig` also uses).
- **No hero** (force change password): the band is opaque at every offset and
  the form starts below the inset. Its ground moved from a raw `#fff` to the
  theme's `surface` so the band and the screen are one colour in both themes.
- **Not needed** (each with its reason in the coverage test): the tab navigator,
  whose stacks all show `AppHeader`; onboarding (a horizontal pager); sign-in
  and sign-up (`AuthHeroLayout`: the brand hero is fixed under the bar, only the
  sheet below it scrolls). Full-screen modals pad by the inset outside their
  scroll.
- **Enforced**: `navigation/__tests__/statusBarProtection.coverage.test.tsx`
  records every stack screen's options and fails on a headerless screen that is
  neither protected nor exempt with a reason.

**E49. Mobile launch fallback: the splash's own icon sizes.**
`ACCEPTED 2026-11-01` Mobile only. `LaunchView` (what shows if the Android
launch screen's cap passes, and on iOS) must be the Android launch screen, or
the handover is visible. Its sizes are the platform's, not ours: the adaptive
icon drawn at **288 dp** and shown through a **192 dp** circle
(core-splashscreen 1.2.0, no icon background;
developer.android.com/develop/ui/views/launch/splash-screen#dimensions). Neither
is in §5: they are not reusable sizes, they copy a system surface. The circle is
`primary[500]` (the icon's background layer) on `light.background`
(`app_background`); the leaf is the launcher foreground layer, bundled byte for
byte as `launch-mark*.png`. **Enforced**:
`navigation/__tests__/LaunchView.splashParity.test.tsx` (bytes per density,
circle colour, sizes, ground).

> **Superseded 2026-11-02** by E50: the launch screen no longer shows the
> launcher icon. On Android 11 core-splashscreen drew it about 1.45 times larger
> than Android 12, so the leaf ran off the 192 dp circle, and the 216 px
> foreground layer was stretched about 4 times (measured on the OPPO rig).
> `launch-mark*.png` and `LaunchView.splashParity.test.tsx` are removed.

**E50. Mobile launch screen: nothing on it.** `ACCEPTED 2026-11-02` Mobile only,
owner decision. No logo, no intro, no spinner: the app opens straight on its
first screen (onboarding on a first launch; Home when signed in; Login when
signed out). Android's launch frame is the app background (`app_background`,
`light.background`) with an empty icon, held until the first screen is drawn;
`LaunchView` is the same background with nothing on it. Tried and rejected the
same day on the device: a "Teal field" intro (the leaf drawing itself, then the
name) on every start, and the intro films; the owner wants a standard app start.
The frame stays up as long as the app takes to load (longer on a development
build, which loads from Metro). **Enforced**:
`navigation/__tests__/LaunchView.test.tsx` (no icon, one background for frame
and view, nothing drawn), `native/__tests__/androidLaunchScreen.test.ts`.

**E51. Navigation-bar protection under the floating tab bar.**
`ACCEPTED 2026-11-02` Mobile only, owner finding on the OPPO (3-button
navigation). Under edge-to-edge the system navigation bar is see-through, and on
the tab screens content scrolled behind its buttons (Profile's "Follow us"). The
floating tab bar (E38) now draws one band over the bottom inset, exactly
`insets.bottom` high, in `background`, opaque, untouchable and hidden from
screen readers; the capsule floats above it. The bottom counterpart of E48's
status-bar band. The native `navigationBarColor` stays banned (edge-to-edge
compliance test). With gesture navigation the inset is small and the band is a
thin strip; with no inset it is not drawn. Screens outside the tab bar are not
covered by it. **Enforced**:
`navigation/components/__tests__/FloatingTabBar.rtl.test.tsx` (band height =
inset, opaque background, under the capsule, silent).

**E52. Unsaved changes: Back / Forward is held only where the browser can cancel
it.** `ACCEPTED 2026-11-02, narrowed the same day` Web only. §15.6 holds links,
router calls, the language switcher, reload and tab close. The browser's Back
and Forward inside the app are held through the Navigation API: its `navigate`
event fires before the URL changes, and cancelling it leaves the App Router on
the page it shows. Chromium (Chrome, Edge) cancels a traversal, both
`history.back()` and the toolbar button after the user has typed (Playwright's
Chromium, 2026-11-02); MDN still calls cancelling a traversal unimplemented, and
Firefox and Safari were not tried, so there Back and Forward are not held and a
dirty form is lost silently. Chromium also refuses a second cancel with no user
action in between: that step goes ahead. Rejected: re-pushing a sentinel history
entry, which works everywhere but leaves a duplicate entry that makes a later
Back do nothing, and clears Forward history as soon as a form turns dirty. Also
outside the guard: code calling `next/navigation`'s router directly - the auth
and role guards (they only redirect a signed-out or wrong-role user, whose save
could not succeed), login, email verification, accepting an invitation, merchant
sign-up, the subscription success page, the forgot-password form and
`use-sales-period`, none of which holds a guarded form. A guarded page must
navigate through `@/i18n/routing`. **Enforced** (what is held):
`lib/__tests__/unsaved-changes.test.ts` (links, reload, the store),
`i18n/__tests__/routing-unsaved-changes.test.tsx` (router calls),
`hooks/__tests__/use-auth-broadcast.test.tsx` (sign-out),
`components/__tests__/language-switcher.test.tsx`,
`apps/web/tests/visual/unsaved-changes.spec.ts` (Back / Forward in Chromium,
production build); nothing for what is not.

**E53. The marketing header sits at `z-30`, not the `z-10` of §7.6.**
`OPEN 2026-11-03` Web only. Six marketing pages and sections layer their own
content at `z-10` in the same stacking context as the fixed header, so a `z-10`
header is painted over by them while scrolling. Before 2026-11-03 it was an
off-scale `z-50`, level with modals. `z-30` keeps it above page content and
below drawers, modals and toasts; its dropdown panel stays `z-20` inside the
header's own context. The cleaner fix is moving that page content to `z-0`,
which is a pass over every marketing page. Needs a design call: accept `z-30`
for the marketing header in §7.6, or schedule that pass. **Enforced**: nothing.

**E54. Desktop nav labels are 10px between 1024 and 1279px.** `OPEN 2026-11-03`
Web only. §3.2 keeps `text-xs` (10px) off UI copy, but six top-level labels in
French do not fit one row at `lg` at 12px. From `xl` they are `text-sm`.
Options: fewer top-level items, the sheet menu up to `xl`, or accept 10px here.
Needs a design call. **Enforced**: nothing.

**E55. The desktop nav disclosure chevron is a 24px target.** `OPEN 2026-11-03`
Web only. Each dropdown parent is a link with its own chevron button that opens
the panel by keyboard and click (WAI disclosure-navigation pattern). The button
meets WCAG 2.2's 24px minimum but not §5.6's 44px: the row has no room at `lg`.
Hover still opens the panel and the parent link stays a full-size target.
**Enforced**: `components/layout/__tests__/header-a11y.test.tsx` (keyboard open,
Esc, focus return); nothing for the size.

**E56. The public store page has no loading skeleton.** `ACCEPTED 2026-11-23`
Web only, `/[locale]/m/[slug]`. §15.3 asks for a skeleton past 300 ms, but a
`loading.tsx` starts the stream with status 200, so a hidden or unknown store
would answer a soft 404 (Next.js `loading#status-codes`). The owner chose a real
404 (2026-11-23). The wait is designed away instead: the page is cached and
refreshed in the background every five minutes (stale-while-revalidate: a
visitor after the window still gets the cached page while it refreshes), so only
a store's first visit since the deploy waits on the API. A failed request shows
the route's error page with a retry. **Enforced**:
`m/[slug]/__tests__/route.test.tsx` (404 from page and metadata, failure to the
error boundary, cache time), `tests/visual/store-page.spec.ts` (a real store
renders, then comes from the cache); nothing stops a `loading.tsx` being added.

**E57. The Humanity Mission page writes in the hand face beyond §13.13.**
`ACCEPTED 2026-12-11` Web only, `/humanity-mission`, built to the owner's
approved preview. Three placements go past the rules they touch: the founder's
signature under his letter ("Salem", "سالم") and the thank-you card's message
are set in `font-annotation` (Caveat, Aref Ruqaa in Arabic), which §3.1 and
§13.13 keep for annotations; the message signs off with `InkHeart`, as §13.14
allows for words that say thank you. The five goal cards carry `InkGoal`
drawings where the old page had no card art, past §13.16's one-for-one rule. The
letter, the message and the goal copy are the owner's own words, in a white card
on cream at the Body long role; the signature takes the Annotation role in
`text-brand-green`. Not a precedent for another page. **Enforced**:
`humanity-mission/__tests__/page.test.tsx` (the faces, the drawings in goal
order); `tests/visual/handdrawn.spec.ts` counts the page's marks.

## 20. Governance Rule

**When a new design decision is introduced and is likely to be reused, it does
not get implemented only in the page.**

The sequence is fixed:

1. **Ask whether it belongs in the system.** Will a second screen plausibly need
   this? If yes, it is a system decision, not a page decision.
2. **If reusable: add or update the token / component rule first.**
3. **Update this document** - the token table, the component section, and §19 if
   it creates an exception.
4. **Then implement the UI using the new standard.**

If it is genuinely one-off, it still gets an entry in §19 with the
justification. **"One-off" is a claim that needs recording, not a way to skip
recording.**

### What counts as a governance event

- A colour, spacing, radius, shadow or duration value that does not already
  exist.
- A new component, or a new variant/size of an existing one.
- A new interaction pattern not in §14.2.
- A deliberate deviation from any rule in this document.
- A change to a shared primitive in `packages/ui` or `components/ui`.

### What does not

- Composing existing components in a new arrangement.
- Page-specific copy, imagery or content layout that uses only existing tokens.

### Keeping this document true

**This document must evolve with the product.** A rule that no longer describes
the code is worse than no rule, because it is trusted. When implementation and
this document diverge, either fix the code or update §19 with the exception -
never leave the contradiction silent.

Re-run the audit (`DESIGN_AUDIT_REPORT.md`) after any change to
`tailwind.config.ts`, `globals.css`, or the mobile token files.

---

## 21. Contradictions Found and Resolved

This document was compared line by line against `CLAUDE.md`, the
`.claude/rules/*.md` files, the shipped implementation, and
`DESIGN_AUDIT_REPORT.md`. Contradictions found are listed with their resolution
and the evidence behind it. **Where no evidence decides the question, the entry
is marked UNRESOLVED and no choice was made.**

### Resolved by evidence

**C1. Spacing scale.** `.claude/rules/ui-ux.md` documents
`space-3 = 16px, space-4 = 24px … space-10 = 96px` as the standard. §4.2 of this
document requires Tailwind's numeric keys to keep their defaults.
**Resolution:** the rule file describes the current _defect_, not the standard.
Evidence: `DESIGN_AUDIT_REPORT.md` Part 1 (default `4` = 16px, current = 24px;
`Button sm` renders taller than `Button lg`). **Action: correct `ui-ux.md`.**

**C2. Radius scale.** `ui-ux.md` states `rounded-md = 12px`,
`rounded-xl = 20px`, `rounded-2xl = 24px` (the web values). §6.1 adopts the
mobile scale (`md` 8, `xl` 16, `2xl` 20). **Resolution:** unified on the mobile
scale because it is the conventional ramp and because `md`/`lg` are currently
_transposed_ between platforms, so a ported component silently changes shape.
Tracked as §19-E6 `PLANNED`. **Action: correct `ui-ux.md` when E6 lands, not
before** - the rule file correctly describes web today.

**C3. Font families.** `ui-ux.md` states body is Inter and `font-heading`
resolves to Playfair Display, with a paragraph asserting Playfair is the only
display face. **Resolution:** the code loads **Quicksand** and **Comfortaa**
(`app/[locale]/layout.tsx:2`), and `font-playfair`/`font-display` are aliases of
`font-heading` (`tailwind.config.ts:118-119`). The code wins. **Action: correct
`ui-ux.md`.** Audit V11.

**C4. Component availability.** `ui-ux.md` lists `progress`, `table`, `command`
and `popover` as available. **Resolution:** none exists in either
`apps/web/src/components/ui/` or `packages/ui/src/components/`, verified by file
existence. `avatar`, `sheet` and `tooltip` exist **only** in `packages/ui`, so a
web import following the documented path fails. `textarea` exists and is
undocumented. **Action: correct `ui-ux.md`.** Audit V12.

**C5. `secondary` colour.** `ui-ux.md` gives `secondary` as `#FFA000`;
`globals.css:14` defines `--secondary: 41 47% 56%` (`#C4A25A`). **Resolution:**
both values exist - `#FFA000` is `secondary-700` in the mobile ramp, `#C4A25A`
is the web `secondary` token. The rule file conflated a ramp step with the
semantic token. The semantic token is `#C4A25A`. **Action: correct `ui-ux.md`.**
Audit V13.

**C6. Status badge pattern.** `ui-ux.md` and the previous `DESIGN.md` both
specify `bg-X/10 text-X border-X`. §2.5 replaces it with a solid fill.
**Resolution:** the tint pattern **fails AA for 7 of 8 status colours** at 12px
semibold (measured: warning 2.45, secondary 2.25, info 2.82, accent 3.01,
destructive 3.31, error 4.28, success 4.49; only primary passes at 8.95). This
is not a preference, it is a compliance failure. **Action: correct `ui-ux.md`
and migrate badge usages.**

**C7. Raw hex.** `CLAUDE.md:460` states "Never use raw hex values".
**Resolution:** the rule stands, with exactly two accepted exceptions
(`opengraph-image.tsx`, `partner-kit`) documented in §19-E11. The audit's 221
occurrences are closed as of 2026-12-11: the few values left are listed with
their reasons in §19-E11 and held there by `raw-hex.ratchet.test.ts`.

**C8. Foreground colours in `globals.css`.** `--accent-foreground` and
`--destructive-foreground` were both white, contradicting §2.4. **Resolution:**
measured at 3.38 and 3.78 against their fills - both were live AA failures. §2.4
was correct; the CSS was wrong. **Both closed 2026-09-01** - `accent` took dark
ink (5.76), `destructive` kept white and darkened its fill instead (4.98). See
§19-E1 and §19-E2.

### Unresolved - require a human decision

**U1. `destructive` foreground (§19-E2).** `RESOLVED 2026-09-01` - the second
option was taken: the fill darkened to the existing `error` red `#D32F2F` and
white was kept, measuring 4.98. The original wording named `error-600 #C62828`,
which is not a token this repo defines. **A narrower question remains open as
E31:** the `/90` and `/80` hover states still measure 4.37 and 3.75, because
fading a fill toward a white page lightens it.

**U2. `border` contrast (§19-E4).** `RESOLVED 2026-09-01` `--input` darkened to
3.22-3.65 across both themes and both CSS scopes. `--border` stays unchanged for
decorative use. Gated by `tests/visual/contrast.spec.ts`.

**U3. Mobile button `sm` (§19-E13).** Mobile uses 32px; §5.1 standardises 36px.
Whether to change mobile or carve out a platform exception is deferred to the E6
migration. **No change made.**

### Claims this document does not make

Per §19-E17: **no route was opened in a browser while authoring this document.**
Every value here is static analysis, computed contrast, or a measurement of the
compiled CSS. Nothing in this document asserts how a rendered screen actually
looks, and no visual coverage is claimed. The outstanding work is a per-route
pass at 360/768/1280, in `en`/`fr`/`ar`, in both themes.

---

## 22. Change Log

Append-only. Record what changed and why, so a future reader can tell a
deliberate decision from a drift.

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-24 | Rewritten as the governance system. Colour rules rebuilt on measured contrast; §2.5 badge pattern replaced after the tint pattern failed AA for 7/8 statuses; spacing moved to named tokens per §4.2; radius unified on the mobile scale (§6.1, E6); §19 and §21 added. Supersedes the descriptive version at `DESIGN.v2.bak.md` and the original at `DESIGN.md.bak`.                                                                                                                                                                                                                                                                                                                                      |
| 2026-09-01 | §19-E1 and §19-E2 closed for light mode - the two AA text failures on coral. `--accent-foreground` moved to dark ink (3.38 -> 5.76); `--destructive` darkened to the existing `error` red `#D32F2F` (3.78 -> 4.98), fixed in `globals.css` **and** the scoped `merchant-signup.css`. §2.4 rows updated to the new measurements. Two new exceptions opened by the same work: **E31**, alpha hover lightens a filled control (4.37 / 3.75), and **E32**, the screenshot suite cannot detect a colour-token change - covered instead by `tests/visual/contrast.spec.ts`.                                                                                                                                      |
| 2026-09-01 | §19-E33 opened and D3 resolved. `/parcless-bag` was built on `bg-primary` / `text-primary`, which invert under `.dark` while its hardcoded colours do not: 25 of 44 text pairings failed in light and 40 in dark. Its palette is now pinned to ten page-scoped `--pb-*` tokens with **no `.dark` block**, so it renders identically in both themes; five values moved by the minimum lightness step on their own hue. 0 of 87 text nodes fail, gated by `tests/visual/contrast.spec.ts`.                                                                                                                                                                                                                   |
| 2026-09-01 | §19-E31 resolved. The destructive hover was an alpha (`/90`, `/80`) that composited the fill toward the page; re-measured at HEAD it was 4.25 / 3.64 in light, and a dark-mode Badge instance at ~4.4 had never been recorded. Both now use a solid `--destructive-hover` from the existing error ramp - `error-600` in light (5.38), `error-100` in dark (13.85), `error-600` in both `merchant-signup` scopes. Normal, hover, focus and disabled are gated in `contrast.spec.ts`. Corrects the E2/D1 claim that `error-600 #C62828` did not exist.                                                                                                                                                       |
| 2026-09-01 | §19-E4 resolved (D2). `--input` split from `--border` and darkened to pass WCAG 1.4.11's 3:1 for control boundaries: `174 8% 50%` in globals light (3.65 on white), `180 10% 38%` in globals dark (3.25 on card), matching values in merchant-signup. `--border` stays unchanged for cards, dividers and separators. Follows the same pattern as mobile M17 (outline vs outlineVariant). Gated by `tests/visual/contrast.spec.ts` "input boundary meets 1.4.11".                                                                                                                                                                                                                                           |
| 2026-10-07 | §19-E35 opened. Mobile `GoogleSignInButton` stopped rendering Google's prebuilt artwork, whose "Continue with Google" was an outlined English path in every locale. It now renders the unmodified "G" logo next to the translated `auth.continueWithGoogle` label, using Google's light-theme branding values (stored as `googleSignInButtonColors`), with four recorded deviations: platform font, 56px height, full width, light-only.                                                                                                                                                                                                                                                                   |
| 2026-10-14 | §3.1, §3.4 and §13.13 added: the hand-drawn annotation. An annotation face (Caveat for Latin, Aref Ruqaa for Arabic) and one marketing component, so a note can point at a link the way a person would. Governed as a system decision under §20 rather than a page style: the face is restricted to this role, never headings or UI copy. First use: the "Join local heroes" section that replaces the newsletter signup in the marketing layout.                                                                                                                                                                                                                                                          |
| 2026-10-14 | §13.14 added, with §2.2, §3.4, §8.3 and §13.13 amended: hand-drawn marks on the homepage (circle, marker underline, pink highlighter, spark burst, pen arrow, and the §13.13 note built from them). Owner decisions: brand-mapped colours (gold on teal, `brand-green` on cream) plus one `accent-300` highlighter per page; handwriting limited to notes, headlines unchanged. §8.3 rule 6 allows `stroke-dashoffset` for the draw-on only. Spec: `.claude/work/handdrawn-landing.md`.                                                                                                                                                                                                                    |
| 2026-10-15 | §13.14 rollout beyond the homepage, after owner sign-off: at most three marks per page (hero plus up to two argument-carrying sections), none on photos or task UI, hero `load` and everything else `static` where a page has no scroll reveal. `HighlighterMark` now forces `primary-500` on its word (green emphasis is 3.08 on the pink). Marked: consumer, companies, esg, partners, marketplace-surprise-bag, how-to-collect, food-waste-facts, humanity-mission, mission-driven, dream, careers, parcless-bag, the city pages and the blog. Skipped: contact, coming-soon, locations index. Spec: `.claude/work/handdrawn-marketing-rollout.md`.                                                     |
| 2026-10-15 | Four fixes: (1) Section 4: styles moved from unrendered styled-jsx to `Section4.module.css` (server HTML); fixed `primary-500` ground (dark mode had the gold heading at 1.09); 500ms reveal, hidden only under `scripting: enabled`; loop runs only near the viewport; in Arabic the pinned track now travels right (it pushed every card off-screen) and card text starts at the right. (2) §19-E22 regression: one `@radix-ui/react-direction` copy, so Arabic Tabs and menus are RTL again. (3) City pages localized (`CITY_PAGE_COPY`). (4) Careers form is a real application flow (`careers-applications.md`).                                                                                      |
| 2026-10-15 | §13.15 added and §13.14 amended for the Heroes Wall (`/heroes`): a new marketing component for showing a person, and `InkHeart`, a primitive that only signs off a thank-you. Governed here before shipping, per §20. Its first version is superseded by the next row.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-10-15 | §13.15 rewritten, §19-E36 opened: the Heroes Wall rebuilt to the owner's mockup ("each detail matters"), then trimmed at the owner's request. Full-photo cards with gold/teal rank badges and leaf/cloud figures, stat tiles, four pill tabs, a curved hero edge, and the slogan with its gold stroke, ticks and rayed globe under the download button. No hero photo. New: `InkGlobe`, `SparkBurst rays={3}`, a gold `HighlighterMark`.                                                                                                                                                                                                                                                                   |
| 2026-10-15 | §13.14 Colour: a mark never takes the colour of the word it marks; a new `cream` tone circles a gold word on the teal ground (homepage "TROIS", `/dream`). §8.1 applied to the scroll reveal: 2.1s to 700ms, stagger delays scaled to a third, reduced-motion fade 1.5s to 350ms; guarded by `reveal-timing.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-10-15 | §19-E37 opened, §13.14 amended: owner-requested hand-made touches. Homepage: "Trois étapes" rebuilt as three taped tickets (no pinned horizontal track), "Points et prix" moved into its own section as a jar filled from the new `GET /public/season`, a free-app note under the hero's download button, store buttons under the "Join local heroes" subtitle (shared `StoreButtons`). Elsewhere: the "-70%" circled on `/consumer`, "40%" underlined on `/food-waste-facts`, a zero-commission note on `/marketplace-surprise-bag`, a next-city note on `/dream`, the key figure highlighted in each blog post, and a localized 404 with `InkBag`. New: `PenArrow` `up` and `ahead`, `InkBag`, `InkJar`. |
| 2026-10-15 | §19-E37 follow-up: the three tickets are one size whatever their copy (`grid-auto-rows: 1fr`, perforation at the foot); the pickup ticket shows the shop's code being typed into the app, the real flow (the consumer never holds the code); the Section 4 wave is back over Section 3's bag. Section 5 and the marquee left styled-jsx for CSS modules (hydration mismatch), and `<style jsx>` is now a lint error.                                                                                                                                                                                                                                                                                       |
| 2026-10-15 | §19-E37 round two, §13.14 table: `InkLoop` (Section 3's cycle), a "bientôt !" note in the app-launch popup, an "on recrute !" sticker on `/careers`, a ring on each city page's first neighbourhood, underlines on the key figure of `/esg` and `/companies`, and "fait à Tunis" in the footer.                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-10-16 | §19-E37 round two, §13.14 table: the `InkLoop` round Section 3's bag removed at the owner's request, and the component with it (it had no other use). Section 3's only marks are its two sparks, guarded by `touches-round-2.test.tsx`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-10-17 | §19-E38 opened, §13.7 amended: the mobile tab bar is now a floating white capsule with a label on every tab and a sliding cream indicator (owner's pick from five concepts); Arabic Profile tab label shortened to "حسابي". §19-E39 opened: the Home offer-card strip colours recorded, Urgent moved to watermelon `#D63850`, Hottest/Today/Tomorrow flagged for contrast.                                                                                                                                                                                                                                                                                                                                 |
| 2026-10-17 | §19-E38 revised and §13.7 amended: at the owner's request the tab bar takes the HTML concept's exact values (68px, 14px side gap, 6px inner padding, pill radius 18) and drops its labels; icons grow to 26. The labels' removal is recorded as an owner decision against §13.7.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-10-17 | §19-E39 resolved: Hottest, Today and Tomorrow strips moved one step darker (`#B45309`, `#15803D`, `#4F46E5`) at the owner's choice; all four strips pass AA for the white copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-10-17 | §19-E40 opened: sign-in and sign-up rebuilt as design B (brand headline on teal, form on a cream sheet, Google first, password rule chips under the field instead of the pop-up panel). Brand gold `#C4A25A` added to the mobile palette as `base.gold[500]`.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-10-17 | §19-E34 revised: Pastry split out of Bakery as its own home/favourites/search category (nine categories). §19-E40: auth primary buttons are pills (`shape='pill'`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-10-17 | §19-E40: the auth headline's gold line is `5xl` (36) under a `7xl` statement, each line fitting itself; French sign-in reads "ÉCONOMISEZ DE L'ARGENT." in full.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-10-17 | §19-E40: the Arabic auth headline uses the primary family in bold (Bebas Neue has no Arabic glyphs; the regular fallback read thin).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-10-17 | §19-E40: on sign-up a broken password rule shows as the red field and its chip only; the matching red text under the field is gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-10-18 | §3.4 and §13.13: hand-drawn notes show on phones, in flow, at `text-xl` below `sm` (owner request). Marketing sections that slide content in from the side clip their own horizontal overflow (`overflow-x-clip`); Android Chrome widened the page around them despite `overflow-x: clip` on `<html>`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-10-20 | §3.1: font stacks rebuilt in `lib/font-stacks.ts` and set on `<html>` per direction (owner request: Arabic and first-paint audit). Arabic body text rendered in Segoe UI on Windows, because each face's own `fallback` list put `system-ui` before Noto Sans Arabic; those lists also stopped next/font from emitting its size-matched fallback faces. Web faces now come before every fallback, RTL puts Noto first in every stack (not only on `body`), and hand-written stacks (auth theme, FAQ, partner kit, two undefined variables on marketing) use the shared properties.                                                                                                                         |
| 2026-10-21 | §13.16 opened: ink pieces, a second hand-drawn family that carries content and does not count toward §13.14's cap (owner pick from a concept page: pieces 1, 2, 3, 4 and 6; the pen route between steps was declined). New: `PenStrike` (/how-to-collect), `InkIcon` (/contact, /consumer quick wins, homepage audience split, /locations), `InkTick` (/how-to-collect lists), `TapedPrint` (/blog featured photo), `Postmark` (/contact).                                                                                                                                                                                                                                                                 |
| 2026-10-21 | §8.4 added: one scroll reveal for every marketing page, taken from `/parcless-bag` at the owner's request. Each element rises in once 12% of it is in view (700ms, ease-out `cubic-bezier(0.25, 0.46, 0.45, 0.94)`, 36px), instead of a whole section at once. `ScrollRevealObserver` in the marketing layout replaces the page's own observer.                                                                                                                                                                                                                                                                                                                                                            |
| 2026-10-21 | §13.14 ink palette, owner decision after Odoo's annotations: on light grounds circles are `ink-aqua`, underlines `ink-sky`, a sentence-ending underline `ink-blue` with an `ink-sky` dot for its full stop, and the highlighter `ink-marigold` by default (pink stays available). Circle and underline now sit behind the letters (`z-index: -1`) instead of over them. The inks are below 3:1 on light grounds and accepted as decoration; the dark teal ground keeps gold and cream.                                                                                                                                                                                                                     |
| 2026-10-21 | §13.13 CTA note, owner decision: one note per page may point at the page's main button and does not count toward the three-mark cap. Added on `/consumer` (closing store buttons) and `/partners` (hero kit button).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-10-21 | Section waves: the 14 inline 1440-wide wave dividers on /careers, /consumer, /esg, /how-to-collect and /humanity-mission are one `SectionWave` component (`components/sections/SectionWave.tsx`). It overhangs the section edge by 1px: the wave height is fractional at most widths, and ending exactly on the edge let a sub-pixel strip of teal show through as a grey line under the wave. Two raw `#f9f3f0` fills became `fill-cream`.                                                                                                                                                                                                                                                                |
| 2026-10-24 | §13.10 applied on mobile: toasts at the bottom centre above the tab bar and the Android keyboard, errors stay with a close button, success 4 s, live region; `toastPolicy.test.ts` enforces it. §19-E42 opened: one toast at a time, not three stacked (library limit).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-10-28 | §3.1 and §19-E43: the mobile offer details screen rebuilt as design C (owner pick). Fraunces (OFL, 9pt SemiBold and Bold) bundled as the mobile display face for its store name, price and reserve button; `#017C6E` added to the mobile palette as `base.brandGreen[500]`; fact cards at 12px with short copy; green save pill with white text; the reserve bottom sheet folded into the footer.                                                                                                                                                                                                                                                                                                          |
| 2026-10-28 | §19-E44 and §19-E34 revised: the mobile checkout rebuilt as design C alive (owner pick). The offer sheet continued, sticker art in the Home rail style on its choice tiles and hero (seven new in-house SVGs, tiles on existing 50-step tints), Fraunces for the store name, price and button, motion with React Native Animated (no new dependency) and haptics. §16: delivery has no distance limit; the fee reads "Calculating…" until the delivery point is known.                                                                                                                                                                                                                                     |
| 2026-10-28 | §19-E44 and §16: checkout has no dead ends. The delivery map is shown at once and the point can be set by hand (GPS only pre-fills it; refused, blocked and no-fix each say so with their action); leaving is blocked only while the order is being placed; a gone offer and a failed load are told apart, with "See other offers" or "Retry".                                                                                                                                                                                                                                                                                                                                                             |
| 2026-10-28 | §19-E44: the delivery point's location states read each platform as it is. Approximate (Android coarse only, iOS Precise off) moves the map near the user without setting the point, with "Use precise location" or "Open settings"; restricted says location is not available on this phone and offers nothing. Android asks for precise and approximate together.                                                                                                                                                                                                                                                                                                                                        |
| 2026-10-28 | §3.1, §3.4, §3.5: mobile type system (owner decision). Inter, Comfortaa (titles 20px and up) and Noto Sans Arabic bundled, one file per weight; every text by role through the `Text` atom (new roles screenTitle, sectionTitle, cardTitle, button, price, priceLarge, priceOriginal, number, stat), numbers tabular. Fraunces and Bebas Neue retired (§19-E40, E43, E44 typography superseded).                                                                                                                                                                                                                                                                                                           |
| 2026-10-31 | §19-E46 opened: the "saved offer is back" consent sheet, the "It went fast" notice and the per-offer alerts row (mobile), recorded under §20 against existing tokens: promise circle 40 = `sizing.avatar.md`, check circle 48 = `sizing.avatar.lg`, row height 56 = `touchTarget.large`. The sheet's 32 x 4 drag handle (Material 3) is the one exception; six older sheets keep 40 x 4.                                                                                                                                                                                                                                                                                                                   |
| 2026-10-31 | §19-E47 opened: `NotificationAccessCard`, the notification permission asked from a tap only (order success modal, driver's jobs), never at sign-in. Existing tokens only: `primaryContainer`, `radius.lg`, `md` padding, `sizing.icon.md`, `lg` outline Button.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-11-02 | §19-E50 accepted and §19-E49 superseded: the mobile launch screen shows nothing but the app background (owner decision). No launcher icon on the Android launch frame, no logo or intro in LaunchView; the app opens on its first screen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-11-02 | §19-E51 accepted: the floating tab bar draws an opaque band in `background` over the bottom inset, so the Android navigation buttons no longer sit on scrolling content (owner finding, 3-button navigation).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-06 | §13.18 added, §3.1 and §3.4 amended: the automatic offer cover (owner pick, look B "Cream and ink"). An offer with no photo shows the shop's photo, else a cover drawn by the app from the shop's type and name (cream ground, brand-green line icon, Comfortaa name, Caveat type label; Arabic sets the label in the body face). One decision function and one icon set in `packages/shared`. Caveat gains its second role and is bundled on mobile (`Caveat-SemiBold`, subset); the cover name is the one Comfortaa below 20px. Nothing is stored; `via.placeholder.com` leaves the mobile card.                                                                                                         |
| 2026-12-06 | §13.19, §13.20 and §13.21 added, §13.18 amended: the offer window (owner pick, concept F). The Surprise Bag (New and Edit) and the manual offer are made in one `max-w-6xl` window of three columns that fits 1280 x 650 without scrolling and never scrolls sideways; the offer card is the photo field and shows the full automatic cover on web; one quantity stepper with no spin arrows; one price block with discount chips and the customer price worked out, a stored price no chip gives kept as stored.                                                                                                                                                                                          |
| 2026-12-11 | §19-E11 and §21-C7 amended: raw hex in web `src` moved to tokens (88 occurrences in 22 files that morning, 221 at the audit); what remains is listed with its reason and values and held by `raw-hex.ratchet.test.ts`. The loyalty tier colours stay open as a §20 decision.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2026-12-11 | §13.16 amended (the `InkGoal` set: tshirt, pants, shoes, schoolbag, medicine) and §19-E57 accepted: the Humanity Mission page rebuilt to the owner's approved preview (letter, five live goals, thank-you card), with the signature and the thank-you message in the hand face and the goal cards drawn.                                                                                                                                                                                                                                                                                                                                                                                                   |
