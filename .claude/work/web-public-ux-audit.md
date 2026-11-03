---
status: in-review
scope: web
gate:
  pnpm --filter @foodwaste/web type-check && pnpm --filter @foodwaste/web lint
  && pnpm --filter @foodwaste/web test && pnpm --filter @foodwaste/web
  check:design && pnpm --filter @foodwaste/web check:bundle
---

## Intent

Fix the UI/UX audit findings (2026-11-03) on the public web pages - marketing,
auth, legal, referral and the shared header/footer - so keyboard, screen-reader,
Arabic (RTL), reduced-motion and phone users can use them. Branch
`fix/web-public-ux-audit`.

## Constraints

- DESIGN.md is binding; a value it does not define is a §20 event, reported, not
  invented. Visual appearance stays the same unless a rule requires a change.
- New strings in en / fr / ar in the same change, namespaces registered.
- Behaviour changes get an RTL test (keyboard, focus, error, recovery paths).

## Tasks & Acceptance

Shell + auth (agent A)

- [x] Skip link to `#main-content`, first focusable element
- [x] Desktop dropdowns open by keyboard and click (disclosure button,
      `aria-expanded`, Esc closes, focus returns); `aria-current` on nav links
- [x] Mobile menu: Esc closes, focus moves in and is trapped, returns to the
      hamburger; no `role=menu`; `dvh`; z-index on the §7.6 scale
- [x] Language switcher: keyboard operable (Radix DropdownMenu); mobile opens
      the picker instead of cycling with reloads
- [x] Header no longer scrolls to top on back/forward
- [x] Targets >= 24px everywhere, 44px on hamburger, language, password toggle,
      back links; footer links
- [x] Auth: 16px inputs, RTL icon/arrow positions, password toggle reachable,
      `role=alert` + `aria-invalid` + `aria-describedby` + focus first invalid
- [x] Auth overlay pages no longer leave hidden controls in tab order; language
      can be changed on login / forgot / reset / verify
- [x] Reset without token shows an invalid-link state linking to forgot-password
- [x] Verify-email failure offers resend (`POST /auth/resend-verification`)
- [x] Accept-invitation translated, one column below `sm`, keeps values on error
- [x] Referral page translated, store fallback when the app link does nothing
- [x] Error pages offer a way home; root 404 / global-error localized
- [x] Remaining hardcoded aria-labels / alt text translated

Marketing (agent B)

- [x] Marquee and float animations off under reduced motion
- [x] EnterpriseForm: `role=alert`, `text-error`, success focused + announced,
      44px inputs / 48px submit, 16px input text, autocomplete, RTL arrow
- [x] Mission-driven toggle: focus ring, `aria-pressed`, RTL slide, `border-s`
- [x] FAQ: collapsed answers hidden from screen readers, no `max-height`
      animation, no clipping
- [x] Hero: one `priority` image, translated alt text, no hardcoded `dir`
- [x] InfiniteMarquee reachable on phones; stale header comment fixed
- [x] Blog MDX images reserve space; blockquote not coral
- [x] `dvh` on companies; 400ms max on routine transitions
- [x] Parcless form: five labelled fields, autocomplete, no reveal on the form;
      submits through `lib/enterprise-inquiry.ts` (shared with EnterpriseForm),
      tagged "Parcless Bag programme"; success focused + `role=status`, no
      auto-reset; error `role=alert` with values kept (`cta-form.test.tsx`)
- [x] DESIGN.md §19-E37 corrected (hero download note shows on phones)

Gate 1 (2026-11-03): tsc, lint (0 errors), check:design, jest 4551/4551 pass;
check:bundle FAIL (+58 KB every header route, +72-79 KB auth) - Radix
DropdownMenu in LanguageSwitcher + header growth.

Review wave 1 fixes (lenses 1-2; 3-4 pending)

- [x] Bundle: LanguageSwitcher as a disclosure of links (no Radix menu), shared
      disclosure hook with the nav; drop the unused RadioGroup export
- [x] Header: close mobile menu on resize to lg; touch tap on chevron does not
      flash (mouse-only hover); mouse-leave does not close a panel holding
      focus; Esc closes the innermost layer only; header colour follows real
      scroll position after Back
- [x] Language switch keeps the hash; EnterpriseForm, Parcless and
      accept-invitation hold `unsavedChanges` while dirty
- [x] Consumed tokens leave the URL (verify-email, reset-password,
      accept-invitation success) so a switch or reload does not re-submit
- [x] verify-email: unknown `status` without token is an error state, not an
      endless spinner
- [x] accept-invitation: network / 5xx / 429 on verify shows retry, not
      "invalid"
- [x] login: stays submitting until the hard navigation; forgot-password 429
      gets the "too many" message
- [x] reset-password back chevron keeps the hard replace like the other two
- [x] email-verified error state inside a `main` landmark
- [x] Referral: iPhone gets a message when there is no App Store link; long code
      wraps
- [x] request-locale honours q-values (q=0 refused)
- [x] MarqueeTicker loops correctly in RTL; mission-driven Door hover has
      motion-reduce and an RTL arrow
- [x] FAQ answers findable with find-in-page (`hidden="until-found"` +
      beforematch opens)
- [x] Blog images keep their own aspect (no fixed 520px box)
- [x] Inquiry forms: maxLength per DTO, email checked like the backend, a 400
      names the field
- [x] (lens 3) /parcless-bag inline marquee + float loops off under reduced
      motion, duplicate marquee copy aria-hidden
- [x] (lens 3) RTL flip on the remaining right-pointing arrows:
      ParclessBagClient hero CTA, mission-driven Door, consumer x2,
      humanity-mission, marketplace-surprise-bag x2, blog `→`
- [x] (lens 3) accept-invitation: password policy error announced (role=alert),
      PasswordVisibilityToggle on its password field
- [x] (lens 3) request-locale.ts comment matches global-error (path only)
- [x] (lens 4) tests that would catch: focus on a second failure, the
      forgot-password form, accept-invitation policy failure, verify-email error
      branches, global-error retry click
- [x] (lens 4) one locale-cookie constant (not-found, middleware, test)
- [x] (lens 4) MarqueeTicker text wraps when stopped; reduced-motion test sees
      inline loops
- [x] (lens 4) PasswordVisibilityToggle adopted in merchant-signup and the
      merchant security page

Wave 2 dispatched 2026-11-03: shell/auth agent + marketing agent. Not fixable in
web alone: inquiry payload typed by hand (DTO has no `@ApiProperty`, so no
generated type) - backend.

Production bugs (owner asked to fix, 2026-11-03):

- [x] Enterprise inquiry without a phone is accepted (DTO `@IsOptional`, schema
      default `''`, email omits the empty row) - HTTP + real MongoDB spec, red
      first
- [x] Fields "cleared" with `undefined` are `$unset`: email verification token,
      phone code (expiry, lockout, success), pending TOTP secret, account lock
      (admin unlock, login reset) - real MongoDB specs, red first
- [x] Semgrep `wfa-mongoose-update-undefined-is-noop` refuses the pattern;
      fixtures pass `semgrep --test`; it found the two account-lock writes
- [x] One `escapeHtml` (`common/utils/escape-html.util.ts`) for the four email
      builders
- [x] Open Graph images render in all three locales (font from `assets/fonts`
      via `readFile`, subset without `rlig`, `fonts` only for Arabic,
      right-to-left line layout) - Jest on the options, Playwright on the PNG,
      compared against Chromium by hand
- [x] UnsavedChangesGuard loads its dialog only once a form is dirty: no route
      over the bundle baseline

## Decisions

- 2026-11-03: Parcless form has no email-only lead endpoint
  (`/enterprise/inquiry` requires company, names, phone; both waitlists are for
  app launch / city opening). Asked the owner.
- 2026-11-03 (owner): Parcless posts to `/enterprise/inquiry`; the form grows to
  company, first/last name, email, phone; `message` tagged "Parcless Bag
  programme". Rejected: a new email-only endpoint (backend scope), removing the
  form (extra click).

- 2026-11-03: login focuses the error message, not a field, on a rejected
  sign-in: `INVALID_CREDENTIALS` cannot say which field is wrong (enumeration
  rule), so the message is the thing to read. Lens 3 flagged it; kept.

- 2026-11-03 (owner): fix the three production bugs on this branch.
- 2026-11-03: the dialog of UnsavedChangesGuard is its own chunk (next/dynamic,
  requested when the form turns dirty). The guard had added 54 KB to
  accept-invitation and 22 KB to /parcless-bag for a prompt most visitors never
  see. Rejected: raising the bundle baseline; a native `<dialog>` (a second
  dialog pattern, a §20 event).
- 2026-11-03: Arabic OG font = the mobile master (`assets-src/fonts`) subset by
  `pnpm --filter @foodwaste/web fonts:og`, keeping every feature but `rlig`:
  satori's opentype.js refuses the whole font on `rlig`'s GSUB 5.3 lookup. Cost:
  no lam-alef ligature, kept out of the Arabic copy by a test. Rejected: another
  Arabic face (breaks DESIGN.md parity, support unknown), fetching Google Fonts
  at render time (network on every preview), a downloaded file (unverifiable
  source). `subset-font` 2.7.0 added to web devDependencies (already pinned by
  mobile).
- 2026-11-03: Satori has no bidi algorithm; the Arabic card lays words out
  itself (`lib/og-rtl-line.tsx`). Checked against Chromium + HarfBuzz.
- 2026-11-03: unlock and login reset no longer write `status: ACTIVE`. Login
  reaches the reset only on an active account; an admin unlock revived
  suspended, closed and anonymised accounts, which only the status and restore
  paths may change.
- 2026-11-03 correction (lens 3): the Arabic OG font entry above is wrong on the
  cause. opentype.js parses GSUB 5.3; it throws when it shapes an Arabic word
  through `rlig`, and it applies only isol/init/medi/fina, rlig and liga. The
  subset is still needed; it now keeps exactly those minus `rlig`, and a test
  refuses a shipped font with `rlig`.
- 2026-11-03: file tracing of `join(process.cwd(), 'assets/fonts/…')` checked on
  a production build: `route.js.nft.json` of the OG route lists the font, and
  `next start` serves all three PNGs. No `outputFileTracingIncludes`.

## Open questions

Resolved 2026-11-03: Parcless endpoint (owner, see Decisions); the enterprise
phone 400, the `verifyEmail` `$unset` and the Arabic OG font (fixed, see the
production bug tasks). Merchant social sign-up moved to
`.claude/work/merchant-social-signup.md`.

Found by the review of the production fixes, out of scope (2026-11-03):

- Non-blocking, backend: `verifyPhoneCode` reads the attempt count, verifies,
  then `$inc`s, so N parallel guesses all pass the 5-try check. Needs an atomic
  conditional increment before `argon2.verify`.
- Non-blocking, backend: the phone-verified write does not re-check that
  `phoneNumber` is still the number the code was sent to.
- Non-blocking, web: a form that turns clean and dirty again while a navigation
  is pending lets the navigation run (store `release('clean')`).
- Non-blocking, web: `/[locale]/opengraph-image` builds as dynamic (`ƒ`); the
  file comment speaks of a build-time artifact. Worth a look, not a defect.
- Known limit: Semgrep sees literal `undefined` only; a value undefined at
  runtime is caught by the real-MongoDB specs, not the rule.
- Non-blocking, backend: `GET /auth/verify-email` (redirect) sends a suspended
  or blocked account to `?status=error`, although its email did get verified.
- Non-blocking, backend: `OptOutManagerService.handleOptOut` sends
  `userId: x ? id : undefined`, so an opt-out with no user id keeps the old one.
  Intended or not is unclear.
- Non-blocking, backend: `SmsNotificationService.handleOptIn` has no caller in
  `src`; SMS opt-in looks unreachable.
- Gate note 2026-11-03: the final combined gate run was stopped by low memory.
  Web type-check and lint passed; web jest 190/192 suites, the 2 failures were
  child processes Windows refused to start (`0xC0000142`) in
  `bundle-report.test.ts` and `sentry-source-map-ignore.test.ts`, files not
  touched here. Backend `check:all` passed in the fix wave (5293 tests) and the
  6 touched real-MongoDB specs 398/398. CI is the full rerun.

- ~~BLOCKING (Parcless submit only): wire to which endpoint, or remove the
  form.~~ Resolved by the owner, see Decisions.
- ~~Non-blocking: Google / Facebook / Apple sign-in for merchants on web~~ -
  moved to `.claude/work/merchant-social-signup.md`.
- Non-blocking, found 2026-11-03 (pre-existing, production): /companies
  EnterpriseForm sends phone as optional (deliberate, see its comment) but
  `CreateEnterpriseInquiryDto.phone` is `@IsNotEmpty`, so every inquiry without
  a phone is a 400. Fix is backend (`@IsOptional`) - owner to confirm scope.
- Non-blocking, pre-existing: `UsersService.verifyEmail` (user.service.ts:567)
  sets `emailVerificationToken: undefined`, a Mongoose no-op - the used token
  stays stored (not reusable: the lookup requires `isEmailVerified: false`).
  Rule says `$unset`. Backend.
- Non-blocking, pre-existing: `app/[locale]/noto-sans-arabic-700.ttf` is a saved
  GitHub 404 HTML page; `opengraph-image.tsx:47` feeds it to satori, so the /ar
  share image fails. Needs a real static Noto Sans Arabic Bold font.
- Noticed, out of scope: `CreateEnterpriseInquiryDto` has no `@ApiProperty`
  (generated type is `Record<string, never>`); /parcless-bag inline loops have
  no reduced-motion guard (§19-E33 area); mission-driven hardcoded English "-
  but we hold the tension", `text-[10px]` at /30 and /40, hover-only Door
  tagline.
