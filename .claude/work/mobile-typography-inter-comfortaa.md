---
status: done
scope: mobile
gate:
  pnpm --filter @foodwaste/mobile type-check && pnpm --filter @foodwaste/mobile
  test && pnpm knip && pnpm --filter @foodwaste/mobile check:release-bundle
---

## Intent

Cards and screens set their own font, size and weight (271 hand-set sizes in 57
files, four font families), so the same kind of text looks different from one
card to the next. One type system for the whole mobile app: Comfortaa for big
titles, Inter for everything else, Noto Sans Arabic for Arabic, every role
defined once in `src/design-system/tokens/typography.ts` and used through the
`Text` atom's variants. Owner request and approvals, 2026-10-28.

## Constraints

- Owner choices (2026-10-28): Comfortaa only for screen and section titles (20px
  and up); Inter for card titles, body, labels, buttons and every number;
  Fraunces and Bebas Neue removed (reverses §19-E40, E43, E44); whole mobile
  app; web keeps Quicksand + Comfortaa for now.
- One static file per weight, each its own `fontFamily` (approach A): works on
  minSdk 24. An XML font family loses 500/600 below API 28. The family name
  carries the weight, so a style never sets `fontWeight` next to a bundled face:
  at 700 React Native looks for `<name>_bold.ttf`, and on API 28+ a heavier
  requested weight makes Android synthesise a fake bold.
- Arabic: neither Inter nor Comfortaa has Arabic letters. The `Text` atom picks
  Noto Sans Arabic at the same weight when the app is Arabic (`isAppRTL()` at
  render, never `I18nManager.isRTL`, never at module scope) or the text is in
  Arabic script.
- Numbers use `fontVariant: ['tabular-nums']` (Inter and Noto both have `tnum`).
- iOS: faces are not registered (`UIAppFonts` + Xcode resources need a Mac), so
  iOS keeps the platform face, as it did for Fraunces. Names are the PostScript
  names, so registering them later needs no code change.
- DESIGN.md §3 is updated before the code (§20 governance).

## Fonts

From the Google Fonts API (static instances, `fonts.gstatic.com`), OFL. Checked:
names, OS/2 weight, French accents, € and %, `tnum`, 256 Arabic code points in
Noto.

| File (= `fontFamily`)              | Weight | sha256 (first 12) |
| ---------------------------------- | ------ | ----------------- |
| Inter-Regular                      | 400    | 1b08e7fc267a      |
| Inter-Medium                       | 500    | 8c883f63b2c4      |
| Inter-SemiBold                     | 600    | e7a1aaf7eda9      |
| Inter-Bold                         | 700    | b37284b5701b      |
| Comfortaa-Bold                     | 700    | 990742fd8ec7      |
| NotoSansArabic-Regular / -Medium / | 400 -  | 146b2193f4ae /    |
| -SemiBold / -Bold                  | 700    | d7a418213a9c /... |

## Tasks & Acceptance

- [x] Fonts in `android/app/src/main/assets/fonts` with their OFL files;
      Fraunces and Bebas Neue files removed once nothing names them.
- [x] `typography.ts`: faces by weight and script, roles (screenTitle,
      sectionTitle, cardTitle, body, bodySmall, label, button, badge, price,
      priceLarge, priceOriginal, number, stat); existing styles re-pointed; no
      `fontWeight` beside a bundled face.
- [x] `Text` atom: role variants; `weight` picks the face; Arabic face at
      render.
- [x] DESIGN.md §3 rewritten; §19-E40/E43/E44 marked superseded.
- [x] Guard test: every bundled `fontFamily` has its `.ttf`; no font family
      string outside the tokens; no raw `fontSize` / `fontWeight` / `fontFamily`
      in feature styles (ratchet baseline, ends at zero).
- [x] Migration waves, the baseline shrinking each wave: (1) offer cards and
      Home, (2) offer details + checkout (drop Fraunces), (3) onboarding + auth
      (drop Bebas), (4) orders, profile, driver, merchant, the rest.
- [x] Gate green; snapshots regenerated and reviewed; device check en / fr /
      ar. - moved to docs/owner-checklist.md (2026-12-07); gate and snapshots
      were done at merge

## Decisions

- 2026-10-28: approach A (one file per weight) over an Android XML font family
  (wrong weights below API 28) and variable fonts (poor React Native Android
  support).
- 2026-10-28: typography goes through the `Text` atom's variants rather than
  role objects spread into each StyleSheet: the Arabic face has to be picked at
  render, and a module-level StyleSheet cannot.
- 2026-10-28: the `Text` atom set `textDecorationLine: 'none'` and
  `textTransform: 'none'` by default, which wiped a variant's own (the struck
  original price, the uppercase badge). Now set only when asked for: badges
  rendered through the atom become uppercase, as DESIGN.md §3.4 says.
- 2026-10-28: migration in parallel waves by agents with disjoint files:
  commerce (offers, checkout, orders, favorites, home, search, location pickers;
  retires Fraunces) and accounts (auth, onboarding, leaderboard, donations,
  profile, voting, password components; retires Bebas Neue); then driver,
  design-system atoms and molecules, app shell.

- 2026-10-29: the `Text` atom lost its `size` and `lineHeight` props (214 calls
  had bypassed the roles through them); `typographyBudget` went from a ratchet
  to a gate at zero. Kept by design: pickup-code letterSpacing 8, Avatar
  initials scaled to the avatar, Arabic `letterSpacing: 0` styles (now also done
  by the atom).
- 2026-10-29: gate green (type-check, eslint, 300 suites / 5956 tests / 438
  snapshots, knip, release bundle 6.31 MB). Not run yet: the four
  adversarial-review lenses, a device pass.

## Open questions

- Device check (blocking for release): every role sets a fixed lineHeight.
  LocationHeader recorded (2026-08-30) that a fixed lineHeight clipped text at
  2.0x system font size; check Home, a card and checkout at the largest font
  size, and Comfortaa titles in fr (longer) and ar.
- Owner-visible size changes from the commerce wave: offer details and checkout
  price 32 -> 24 (priceLarge), their main button 18 -> 14 (button), pickup code
  22 -> 28 (stat), filter sheet header 28 -> 24 (screenTitle).
- Accounts wave, owner-visible: onboarding headlines 56 -> 48 and 42 -> 36, CTA
  labels 17 -> 14; auth sub-screen titles 18 -> 24; the auth hero keeps 48 / 36
  but its line heights grow (about 26dp taller): device check that "Sign up"
  stays visible without scrolling at 360x800 (§19-E40). Badges now uppercase
  (the `badge` role). Leaderboard and profile figures move to `stat` (28).
- Non-blocking: iOS registration on a Mac.
- Non-blocking: web body font Quicksand -> Inter, a separate step if wanted.

## Closed (2026-12-06 audit)

Code in master: 7 Inter / Comfortaa faces in
`android/app/src/main/assets/fonts`; mobile tests and snapshots green on
2026-12-06. The device look is an owner step. What is left is in
`open-work-2026-11-12.md` (owner steps and code items), not here.
