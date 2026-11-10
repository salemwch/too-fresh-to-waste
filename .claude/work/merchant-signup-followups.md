---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local && pnpm --filter @foodwaste/web type-check && pnpm --filter
  @foodwaste/web test && pnpm --filter @foodwaste/web check:design && pnpm
  --filter @foodwaste/web check:bundle && pnpm --filter @foodwaste/mobile
  type-check && pnpm --filter @foodwaste/mobile test && pnpm knip:strict
---

## Intent

Finish what PR #177 (`.claude/work/merchant-social-signup.md`) left open, in one
PR (owner, 2026-11-10): a business Google Maps cannot find can still sign up, a
user can turn two-step on from a screen, two-step is safe against a password
holder guessing codes across challenges, and the small gaps the review recorded
are closed. Also clear the red full-history secret scan on master.

## Constraints

- Owner decisions in `merchant-social-signup.md` stay in force: a manual
  business is name, address, map pin and type, stored as
  `locationSource: 'manual'` with no `googlePlaceId`, and goes through the
  existing admin review (`PENDING`); an "Or email us" link sits under the form.
- Two-step stays optional; nobody is blocked for having it on.
- Tokens only in HttpOnly cookies (web) or Keychain (mobile). The TOTP secret
  and backup codes are shown once and never logged.
- The daily backup workflow is out of scope (owner disables it on GitHub).

## Tasks & Acceptance

- [x] History scan: the 5 triaged fixture fingerprints are in
      `.gitleaks-known-history.txt`, each with its reason.
- [x] Manual business, backend: Google and email merchant sign-up accept a
      business without a Places id (name, address, coordinates, type);
      validated, `locationSource: 'manual'`, `PENDING`; HTTP specs on a replica
      set, red first.
- [x] Manual business, web: "My business is not on Google Maps" on the find
      step; name, address, map pin, type; "Or email us" link; both Google and
      email paths; en / fr / ar; tests.
- [x] Two-step settings, web: turn on (QR + manual key, confirm a code, backup
      codes shown once), turn off; security settings page; en / fr / ar; tests.
- [x] Two-step settings, mobile: same, if the app has no screen yet; en / fr /
      ar; tests.
- [x] Two-step per-account limit: failed codes counted per account across
      challenges in Redis; over the limit, verification is refused for a
      cool-down period; Redis down fails closed; specs.
- [x] Remember me: a two-step sign-in keeps the `rememberMe` choice of the
      password step (refresh cookie lifetime); specs.
- [x] Take-over referral: a merchant take-over sends the stored referral to
      loyalty exactly once; specs.
- [x] Gate for the scope, then the four review lenses, then one fix wave.
      Already found for the wave: mobile `MFAVerificationScreen` takes six
      digits only, so a backup code cannot be typed at mobile sign-in (web
      `MfaCodeForm` has a backup-code mode); the new settings section tells
      users backup codes work without the phone.
- [x] One commit set, pushed together, one PR.

## Decisions

- 2026-11-10 (owner) - All follow-ups of PR #177 plus the manual business in one
  PR, committed and pushed together. Backup workflow skipped (owner disables
  it).

### Manual business (contract)

- 2026-11-10 - `BusinessInfoDto` gains
  `locationSource: 'google_places' | 'manual'`, optional and read as
  `google_places` when absent (a web bundle from before the deploy keeps
  working). `google_places`: `googlePlaceId` required, as today. `manual`:
  `googlePlaceId` and `types` refused (400 `VALIDATION_FAILED`);
  `establishmentType`, `formattedAddress` (the street line) and
  `addressComponents.city` (2-100) required; coordinates inside Tunisia, checked
  by the server (400 `LOCATION_OUTSIDE_TUNISIA`), with one shared bounding-box
  constant. `assertPlaceFree` runs only for `google_places`. Both
  `POST /auth/register` (merchant) and `POST /auth/google/merchant-signup`
  accept it; the phone is always required. Rejected: reverse-geocoding the pin
  for the address (a paid call per pin move, and the merchant knows their street
  better than the geocoder).
- 2026-11-10 - Establishment schema gains `locationSource` (enum, default
  `google_places`, no index); no migration, the default hydrates stored
  documents on read. The admin review shows "Added by hand" for `manual`.
  Duplicates of a manual business are left to that review (no place id to
  compare).
- 2026-11-10 - The web pin reuses Google Maps JS (`@react-google-maps/api`,
  `NEXT_PUBLIC_GOOGLE_MAPS_KEY`, already in the CSP): no new map library.
  Without a key or when the map fails, "Use my current location" still sets the
  pin and the "Or email us" link stays. Rejected: Leaflet + OSM tiles (a new
  dependency, and the OSM tile policy discourages app traffic).

### Two-step settings (contract)

Found while reading (2026-11-10): `setup` on an account that already has
two-step replaced its backup codes at once; any session could turn two-step on
with the holder's own phone (owner locked out) or mint new backup codes (a full
bypass for someone holding the password and a session); every failure came back
as `MFA_FAILED`; bodies were unvalidated `{ token }`; the authenticator showed
"Food Waste App". `users/services/mfa.service.ts` is a second `MfaService`
nothing injects.

- 2026-11-10 - `POST /auth/mfa/setup` `{ currentPassword?: string }`: 409
  `MFA_ALREADY_ENABLED` when on. Re-authentication: a local account sends its
  current password (400 `CURRENT_PASSWORD_INCORRECT`); a social account needs a
  sign-in less than 10 minutes old (the session's refresh-token family, first
  `issuedAt`), else 403 `RECENT_SIGN_IN_REQUIRED`. Stores only a pending secret
  with its creation time (10-minute life); no backup codes yet. Returns
  `{ qrCode (PNG data URL), otpauthUrl, manualEntryKey }`; issuer "Too Fresh To
  Waste". Rejected: re-auth by a fresh Google ID token (both apps would need the
  provider flow inside settings; the recent-sign-in rule covers every provider,
  Facebook and Apple included, with one check).
- 2026-11-10 - `POST /auth/mfa/verify-setup` `{ code }` (6 digits): activates
  and returns `{ backupCodes: string[] }`, generated here, shown once. Expired
  or missing pending secret: 400 `MFA_SETUP_NOT_FOUND`. Wrong code: 400
  `VERIFICATION_CODE_INVALID`.
- 2026-11-10 - `POST /auth/mfa/disable` `{ code }` and
  `POST /auth/mfa/backup-codes/regenerate` `{ code }` (app or backup code): the
  code is required (regenerate had none). Same replay mark as sign-in.
  `GET /auth/mfa/status` returns `{ isEnabled, backupCodesRemaining }`.
- 2026-11-10 - Real error codes reach the client (no catch-all to `MFA_FAILED`);
  request and response DTOs, documented, `openapi.json` regenerated. The unused
  `users/services/mfa.service.ts` is deleted.

### Per-account limit, remember me, referral

- 2026-11-10 - Failed codes are counted per account in Redis
  (`mfa-failures:<userId>`, 15-minute window from the first failure) across
  sign-in challenges, disable and regenerate. At 10, every code is refused,
  right or wrong, with 429 `MFA_TEMPORARILY_LOCKED` until the window ends; a
  success clears the count. Redis down: 503, nobody in. Trade-off accepted: the
  holder of the password can keep the owner out for 15 minutes at a time, which
  is what they could do with the password anyway; NIST SP 800-63B 5.2.2 caps
  consecutive failures at 100, this is stricter.
- 2026-11-10 - The challenge stores the password step's `rememberMe`; the code
  step issues the refresh token and cookie with it. Google paths keep `false`.
- 2026-11-10 - A merchant take-over with a referral code emits
  `user.referral-submitted`; the loyalty listener runs the same
  `processReferral`, whose identity record already makes a second claim a no-op.
  Rejected: re-emitting `user.registered` (a second registration for any future
  listener).

### Backend implementation (2026-11-10)

- The shared constant is `ESTABLISHMENT_LOCATION_SOURCES` (with
  `TUNISIA_BOUNDING_BOX`, `isInsideTunisia`) in
  `packages/shared/src/constants/establishment-location.constants.ts`.
  `LOCATION_SOURCES` already names the user-location enum; not reused.
- Setup re-authentication is chosen by whether the account has a password, not
  by `authProvider`: a social account with a linked password types it. Rejected:
  provider-only (a linked password would be skipped).
- "Recent sign-in" is the oldest refresh token of the session family (`sid`), so
  a token refresh does not make a sign-in recent. Rejected: the access token's
  `iat` (renewed on every refresh).
- Disable and regenerate verify the code in the controller
  (`MfaChallengeService`), then call `MfaService`. Rejected: injecting the
  challenge service into `MfaService` (circular dependency).
- `MFA_NOT_ENABLED` does not count toward the per-account limit; a replayed code
  does.
- `GET /auth/mfa/status` now returns `{ isEnabled, backupCodesRemaining }` at
  the top of `data` (the nested `mfa:` shape is gone); the web settings service
  moves with it in this PR.

### Fix wave (2026-11-10)

- `/[locale]/merchant/security` grew 20.3 KB of initial JS on this branch (the
  two-step section; its forms are already a lazy chunk), 0.3 KB over the 20 KB
  per-change allowance. `snapshot:bundle` rewrote the baseline, as
  `.claude/work/web-performance.md` finding 15 prescribes for an intended
  change. Rejected: lazy-loading the whole section (a second chunk-failure path
  and a skeleton on a page whose only job is this section and the password). The
  rewrite also absorbs growth already on master since the 2026-11-08 baseline
  (`verify-email` +16.8, `parcless-bag` +17.5, `companies` +14 KB: routes this
  branch does not touch, all under 20 KB before the rewrite); none is from this
  branch.
- Mobile `unwrapBackendResponse` logs only the field names of a reply with no
  `data` (it logged the whole body, which for two-step setup holds the key).

- Backend wave (2026-11-10): a lost setup race answers `MFA_SETUP_NOT_FOUND` (no
  new code for clients to map); "recent sign-in" reads `authTime` of the newest
  live token of the family, set at sign-in and copied on rotation;
  `restoreBackupCode` writes only while the remaining codes are unchanged. Every
  code goes through `MfaChallengeService.proveCode` (limit, check, used mark,
  action); a failed action gives back its slot, its mark and a spent backup
  code.

## Open questions

- Non-blocking - security: the TOTP secret is stored in plain text and backup
  codes are unsalted SHA-256. Encrypting the secret at rest (a new key in the
  env) and peppering the codes need an owner-set secret on Render; separate PR.
- Non-blocking - `speakeasy` is unmaintained since 2017; `otplib` is the
  maintained choice. Swap with an ADR in its own PR.
- Non-blocking - `POST /auth/mfa/emergency-tokens` stores tokens nothing ever
  accepts.
- Non-blocking - `registerBusinessReferral` reads the referrer, then pushes: two
  concurrent deliveries of the same referral could record it twice. Sequential
  deliveries pay once (identity record). Make it a conditional update in a later
  PR.
- Non-blocking - `main.ts` Swagger contact and servers still name
  `foodwaste.app`; `google-auth.service.ts` imports from `src/...` (before this
  branch); the sessions list `startedAt` is still `$min(issuedAt)`, not
  `authTime`.
- Non-blocking - an account with `isEnabled` and no secret anywhere gets a
  challenge only a backup code answers.
- Non-blocking - translation strings in `apps/web/src/messages/*.json` embed the
  support address as text; code literals now read `SUPPORT_EMAIL`.

## Review findings (2026-11-10) - fix wave

All four lenses done (notes in the session scratchpad `lens1.md`-`lens4.md`).
Gate before the wave: backend `check:all` pass; full `test:db:local` 191 suites
/ 4,983 pass; web full (222 / 5,548), `check:design`, `check:bundle` pass;
mobile full (388 / 7,795) pass; `knip:strict` clean.

Fix (backend):

- [x] B1 Accounts turned on by the old flow keep the secret only in
      `mfaSettings.methods[].secret`: one helper reads `totpSecret`, else the
      active TOTP method's secret, for sign-in, disable, regenerate and status
      (no migration needed). Spec with a legacy-shaped user.
- [x] B2 verify-setup goes through the per-account counter and marks the
      confirming code used.
- [x] B3 A right code never counts as a failure: a Redis failure after the code
      matched (claim / consume / clear / release) releases the slot, and a
      backup code is not spent unless the session or action goes through.
- [x] B10 Raw user documents (admin locked-accounts, and every other raw read
      found) leave out `mfaSettings` secrets: one shared projection, extending
      `common/utils/query-optimization.util.ts`.
- [x] B11 Manual business: `googlePlaceId: null` and `types: null` refused too
      (zod already refuses them).
- [x] B12 Manual city trimmed before both bounds and stored trimmed.
- [x] B13 Take-over keeps the first referral code; a second code neither
      overwrites `referredByCode` nor emits.
- [x] B15 "Recent sign-in" reads an `authTime` carried on every refresh token of
      the family through rotation (OIDC `auth_time`), not the oldest stored
      token (TTL deletes it). Tokens without it count as not recent.
- [x] B16 Regenerate and setup writes are compare-and-swap on the current codes
      / pending secret, so two concurrent requests cannot both win.
- [x] B17 Backend support address literals read `SUPPORT_EMAIL`.
- [x] Stale docs: `md-file/EVENT-PUBLISHERS-STATUS.md`, `src/auth/auth.md`.

Verification gaps (lens 4):

- [x] V1 A replayed code counts toward the per-account limit: assert the count.
- [x] V2 `activatePendingTotp` refuses a secret replaced by a newer setup.
- [x] V3 `user.referral-submitted`: one shared event-name constant for the emit
      and `@OnEvent`, and a spec where the real emitter reaches the real
      listener.
- [x] V4 The API reports a bad city as `businessInfo.addressComponents`: web
      maps that path to the city field; backend refusal specs assert
      `errors[].field`.
- [x] V5/V6 Web `settings.service` and mobile `mfaSettingsService`: URL, method,
      body and unwrap tested against the HTTP client, not a module mock.
- [x] V7 Admin security and merchant settings pages render the two-step section
      (test).
- [x] V8 `updateStatus`, `restore` and locked-accounts responses carry no
      two-step secret (real-Mongo spec, red without the projection).
- [x] V10 `POST /auth/mfa/emergency-tokens` through the rewritten
      `updateMfaSettings`: spec.

Centralise (CLAUDE.md rule 8, after the backend wave):

- [x] C1 The two-step code rules (6 digits, or 8 of A-Z0-9; normalising with
      `toAsciiDigits`) live once in `packages/shared`; backend
      `MFA_CODE_PATTERN`, web `lib/mfa-code.ts` and mobile `utils/mfaCode.ts`
      read them.

Fix (web):

- [x] W1 Pin set before the map loaded: the map centres on it.
- [x] W2/W6 Map or panel chunk fails to load: handled inside the section (map:
      `onUnavailable`; panel: inline error with Retry), not the route boundary.
- [x] W3 Two locate requests: only the latest answer moves the pin.
- [x] W5 Offline with nothing cached: error state with Retry, not a skeleton.
- [x] W7 Arabic-Indic digits accepted in every code field (shared
      `toAsciiDigits`), sign-in step included.
- [x] W8 `revokeObjectURL` after the download starts.
- [x] W9 Every manual-form error at once (pin missing does not hide the
      superRefine rules).
- [x] W/M MFA_NOT_ENABLED on both sign-in code steps: translated, back to sign
      in.

Fix (mobile):

- [x] M1 Offline with nothing cached: error with Retry.
- [x] M3 A disable answer after sign-out does not write the cleared cache.
- [x] M4 Pasted "123 456" keeps all six digits.
- [x] M5 Arabic-Indic digits accepted.
- [x] M6 `MFAVerificationScreen` accepts a backup code (web has the mode).

Not fixed, by decision:

- Replayed code counted as a failure; the password holder can lock the owner out
  for 15 minutes (decided above, NIST 800-63B).
- A success clears slots of wrong codes still in flight: at most a few extra
  tries, bounded by the IP throttle.
- Two setups at once: the newer QR wins; the older one answers
  VERIFICATION_CODE_INVALID and the user starts again.
- Leaving the page while verify-setup or regenerate runs: the codes are not
  shown; status shows the count and "New backup codes" recovers.
- Establishments created outside sign-up default to `google_places`.

Open (non-blocking, later PR):

- Email the owner when two-step is turned on, off or codes replaced, and revoke
  other sessions on disable (OWASP MFA cheat sheet): needs templates in three
  languages.
