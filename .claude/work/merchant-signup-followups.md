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

## Second round (owner, 2026-11-10): the four items left for later

Owner: "go ahead fix those using best practice". Same PR (#178), one push.

### Tasks & Acceptance

- [x] R1 Two-step secrets encrypted at rest, backup codes peppered; a release
      migration converts stored data; HTTP specs and a migration spec on a
      replica set, red first.
- [x] R2 `speakeasy` replaced by a maintained TOTP library, exact pin, lockfile,
      ADR, `dependency-history.md` entry; existing secrets keep working (spec
      with a secret made the old way).
- [x] R3 The owner is emailed (en / fr / ar) when two-step is turned on, off, or
      the backup codes are replaced; turning it on or off signs out every other
      session; specs.
- [x] R4 Swagger names the real product, domains and `SUPPORT_EMAIL`.
- [x] R5 Web and mobile say "other devices were signed out" after on / off.
- [x] Gate, the four lenses once, one fix wave, push to #178.

### Decisions (2026-11-10)

- R1 key: one env secret `MFA_ENCRYPTION_KEY` (32 random bytes, base64),
  required in production by `env.validation.ts`; optional
  `MFA_ENCRYPTION_KEY_PREVIOUS` for rotation. Two purpose keys derived with
  HKDF-SHA256 (RFC 5869): one for AES-256-GCM, one for HMAC-SHA256. Each stored
  value names its key by a short fingerprint, so a rotated key keeps reading old
  values. Rejected: a cloud KMS with envelope encryption (none on Render's plan;
  the platform's secret store is the env), two separate env secrets (two things
  for the owner to rotate in step).
- R1 TOTP secrets (`totpSecret`, `pendingTotpSecret`, legacy
  `methods[].secret`): AES-256-GCM, a fresh 96-bit IV per write, the user id as
  additional authenticated data (a ciphertext copied to another account does not
  decrypt). Stored as `enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`.
- R1 backup codes: HMAC-SHA256 with the derived pepper over the existing SHA-256
  of the code, stored as `<keyId>:<hex>`. The migration wraps the stored SHA-256
  hashes the same way, so no user loses a code. Rejected: argon2id per code (ten
  slow verifies per attempt; an 8-character code with a secret pepper cannot be
  brute-forced offline without the key).
- R1 deploy: expand/contract. The new code still reads a plaintext secret and an
  unwrapped hash (the old version serves during the deploy); the migration
  converts everything; a later release drops the legacy reads. Without the key
  the migration fails and Render keeps the old version. Rollback after the
  migration locks two-step users out of the old code: roll forward instead.
- R2 RFC 6238 window: one step either side (RFC 6238 section 5.2 recommends at
  most one step of network delay); speakeasy allowed two. Secrets stay 160-bit
  base32 (RFC 4226 section 4), so stored secrets carry over unchanged.
- R3 Emails go out after the change is saved, fire-and-forget (a mail failure is
  logged, never undoes the change), only to `MAILABLE_STATUSES`, in the user's
  language, with a "this was not you" path (reset password, support). Turning
  two-step on or off revokes every other session (OWASP session management:
  renew on a privilege change); the current one stays. New backup codes email
  but do not revoke.
- R3 (2026-11-10): the hook is in the controller with a direct fire-and-forget
  `EmailService` call, like the password-reset and Google-linked emails.
  Rejected: a domain event (no security email goes that way). Other sessions end
  per refresh-token family (revoke and mark ended), no revocation-version bump,
  so the caller stays signed in; a token without `sid` ends every session, the
  caller's too (fail closed).

### Second-round fix list (found while building)

- [x] F1 The two-step change email tells a Google / Facebook / Apple-only
      account to "reset the password": word the "this was not you" path per
      provider (auth-scenarios: OAuth users get a provider-specific answer).
- [x] F2 `loyalty.controller.ts` hardcodes `https://toofreshtowaste.com`, a
      second copy of `PRODUCT_WEBSITE_URL`: read the constant.
- [x] F3 Rotation is read-only: nothing re-seals TOTP secrets written under
      `MFA_ENCRYPTION_KEY_PREVIOUS`, so it can never be removed. Add an
      idempotent re-seal (secrets re-encrypted under the current key) and say in
      `auth.md` that peppered backup codes keep the previous key until their
      owner replaces them (an HMAC cannot be re-keyed without the code).
- [x] F4 `MFA_ISSUER_NAME` in `.env.example` looks unused: remove it if no code
      reads it.
- [x] F5 `knip:strict` fails on three unused `PRODUCT_*` exports in
      `common/utils/swagger-document.ts`.
- R1/R2 (2026-11-10): `otpauth` 9.5.2 (ADR 0005). Rejected `otplib` 13.x: eight
  packages, and its CommonJS build requires the ESM-only `@noble/hashes` 2,
  which Jest cannot load without config changes. `MFA_ENCRYPTION_KEY` is
  required everywhere except development and test (staging too); dev and test
  use a public key derived from a label, so no key literal is in the repo.

### R1 deploy, reversed (2026-11-10, after the encryption review)

The "expand/contract" decision above is wrong: the migration converts data while
the old version still serves (Render keeps it up until the new one is healthy)
and on any rollback, and the old version cannot read a sealed secret or a
peppered code, so every two-step account fails in that window. Expand must ship
and be live everywhere before anything is written in the new form.

- New contract: a setting `MFA_SECRETS_AT_REST` (`true` to turn on; off by
  default). Off: the code reads both forms and still writes the legacy form;
  nothing is converted. On: every write seals and peppers, and the release step
  runs an idempotent conversion on every deploy (not a one-shot recorded
  migration), so values the old version wrote late, and values under
  `MFA_ENCRYPTION_KEY_PREVIOUS`, converge to the current key. Order for the
  owner: set the key, merge and deploy (off), then turn the setting on. Rolling
  back past this PR is safe only while the setting is off.
- The release step refuses to start (the deploy fails, the old version keeps
  serving) when a stored value names a key id that is not configured, so a
  changed key can never lock accounts out. It logs the count per key id;
  `MFA_ENCRYPTION_KEY_PREVIOUS` can go once its count is zero. Backup codes
  peppered under a previous key keep it until replaced (an HMAC cannot be
  re-keyed without the code); the count says how many.
- Rejected: two PRs (the same split with a release in between; the setting gives
  the owner the switch without a second review cycle).
- F1 (2026-11-10): the email's "this was not you" path and forgot-password read
  one rule, `socialSignInProvider` (`users/utils/sign-in-provider.ts`): a social
  account (password linked or not) is told to secure that provider account, a
  local one gets the reset link. An HTTP spec drives both routes from one table.
  Rejected: deciding by "a password is stored" (the email would promise a reset
  that forgot-password does not send).
- Non-blocking - accounts stored before `authProvider` existed read as Google in
  both routes (forgot-password's existing behaviour). Count them in production
  (read-only) before deciding a backfill.
- Non-blocking (owner) - a Google account that linked a password can never reset
  it through forgot-password; offering one is a product decision.
- R1 fix wave (2026-11-10): the conversion is a release step
  (`database/release-steps/`, run on every deploy, never recorded), not
  migration 20261110-01 (deleted before it ran anywhere). With the setting off
  the step and its key guard do nothing (no key needed). Rejected: a one-shot
  migration re-registered under a new id each release. A user whose `_id` is not
  an ObjectId is skipped and counted (the app cannot address it).

### Second-round review findings (2026-11-11) - one fix wave

Notes: session scratchpad `r2-lens3.md` (claims) and `r2-lens12.md` (deletions,
edges). Lens 4 ran on R1/R2 before (`r-lens14.md`).

Encryption and release step:

- [x] E1 The key guard runs whatever the setting, whenever a sealed or peppered
      value exists (off after on, a removed key).
- [x] E2 "Reader first" is enforced, not documented: conversion and sealed
      writes start only once a version that reads both forms has booted (a
      marker written at boot); the first deploy of this code never converts,
      even with the setting on.
- [x] E3 The public development key is refused outside development and test by
      `MfaService` and the release step too, not only Joi.
- [x] E4 One parser for `MFA_SECRETS_AT_REST` for the app and the release step
      ('' and spaces read the same way).
- [x] E5 The census counts skipped (`_id` not an ObjectId) and unreadable values
      apart, so "previous key: 0" is reachable.
- [x] E6 `restoreBackupCode`'s retry writes through `storedCode`.
- [x] E7 Docs: rollback past this PR is safe only if the setting was never on;
      JSDoc claims fixed (dev key, product spec name, notice wording).
- [x] E8 `migrate --status` says it reads this shell's env and that counts are
      before pending migrations.
- [x] E9 The migration lock is renewed while a long release step runs; the
      step's scans are bounded.
- [x] E10 Emergency tokens (stored, accepted nowhere) are retired: route, DTO
      and service removed, stored tokens unset by the release step.

Sessions, email, names:

- [x] S1 Turning on or off says what happened to other sessions
      (`otherSessions: 'ended' | 'all-ended' | 'unchanged'` in the response);
      the clients and the email say "signed out" only when it happened.
- [x] S2 Other sessions end in one update (no list-then-update gap), grace-
      period tokens included.
- [x] S4 The web sessions list refreshes after on / off.
- [x] S5 The provider notice also points to the sessions page to sign out other
      devices (securing the provider ends nothing here).
- [x] S6 A missing or empty `authProvider` reads as local everywhere (the schema
      default, what forgot-password does on a hydrated document).
- [x] S7 The email's forgot-password link carries the user's locale.
- [x] S8 The "signed out" line clears when the status changes underneath.
- [x] N1 The remaining product-name copies read `PRODUCT_NAME`; the guard
      catches a copy anywhere in a string.

### Second-round fix wave decisions (2026-11-11)

- E2: the "reader first" marker lives in `schema_release_markers` with three
  states: the app records "booted" at boot, the next release step arms it, and
  only an armed marker plus the setting on seals and converts. Rejected: reading
  the marker before writing at boot (a second PM2 worker or restart in the first
  deploy would seal while the old version serves), and keying on the release
  commit (an env-only redeploy would never turn it on).
- S2: the ended sessions are found by `revokedReason` + `revokedAt` read back
  after the one write. Rejected: listing the families first (a session made
  between the list and the write would be missed).
- S1: a failed revocation still marks the open families ended in Redis (fails
  closed) and answers `unchanged` with a 200; the change itself stands.
  Rejected: answering `unchanged` while those sessions stay valid.
- S1: `all-ended` reuses the existing logout. Rejected: a new sign-out path.
- S5: the provider notice names the website Sessions tab, with support as the
  fallback. Rejected: a mobile link (mobile has no sessions screen).
- E10: `POST /auth/mfa/emergency-tokens` removed; nothing in web, mobile or
  shared called it. `openapi.json` regenerated from real `@nestjs/swagger`
  output, not edited by hand.

Noticed, not fixed (later PRs):

- The Sessions tab exists only in merchant settings on the web; consumers and
  mobile have none, so for them the S5 notice falls back to support.
- verify-email, reset-password and login links in the other emails are not
  locale-prefixed (S7 covered only this email).
- `query-optimization.util.ts` still excludes `mfaSettings.emergencyTokens`;
  harmless once the release step has unset the field.
- The enterprise email subject keeps its existing em dash bytes (N1 kept
  existing bytes).

## Third round (owner, 2026-11-11): the two items noticed in round two

### Tasks & Acceptance

- [x] T1 Mobile "Signed-in devices" on the Security screen (inline, every
      account): each device with its name and last activity, "This device"
      marked, "Sign out" on each other one; empty, loading (skeleton) and error
      states; en / fr / ar. `GET /auth/sessions` and
      `POST /auth/terminate-session/:id` get response DTOs, `openapi.json`
      regenerated, `assertFetchContract` in their HTTP spec; mobile reads the
      generated types. The unused session methods in mobile `authService.ts`
      (they read the wrong shape) are removed.
- [x] T2 Web: the sessions list becomes one shared component in
      `components/dashboard/security/`; merchant settings keeps it, admin
      security gains it (admins and moderators had none).
- [x] T3 The email notice for a social account names where to sign devices out:
      the app's Security screen, or the website's settings (en / fr / ar).
- [x] T4 Every link to the website in an email carries the user's language. The
      three the app opens itself stay at the root path; the others use the
      `/{locale}/` prefix. A spec ties the root-path list to the Android
      manifest's `pathPrefix` entries.
- [x] T5 Signing devices out follows OWASP ASVS 4.0.3 3.3.4: re-authenticate
      first (the password; an account without one, a sign-in less than ten
      minutes old: the rule two-step setup uses, moved to one shared check), and
      "Sign out all other devices" next to the list (web and mobile). Signing
      out the device in hand needs no re-authentication.
- [x] T6 Orders tab empty state scrolls and clears the floating tab bar (owner
      report 2026-11-11: step 3 of "How it works" hidden under the bar in fr).
- [x] T7 Points "How to earn" cards: both cards of a row the same height, points
      level (owner report: "Connexion quotidienne" wraps in fr).
- [x] T8 Deleting the account re-authenticates (owner, 2026-11-11):
      `DELETE     /auth/me` takes `currentPassword` beside `reason` (a validated
      DTO, not an inline type), the shared rule, the per-account wrong-password
      limit and the per-user throttle. Web: the existing delete dialog gains the
      field. Mobile: an inline step on Privacy (no Alert can take a password); a
      failed deletion leaves the cache and session untouched.
- [x] Gate, the four lenses once, one fix wave, push to #178.

### Decisions (2026-11-11)

- T4: `/verify-email`, `/reset-password` and `/login` are Android App Links at
  the root path (`AndroidManifest.xml`, `linking.ts`). A `/{locale}/` prefix
  would make every installed app hand those emails to the browser, and no
  installed version can learn a new path without an update. They carry
  `?lang=<locale>` instead; the web middleware, for a path with no locale,
  redirects to that locale (ahead of the cookie, since the link was written for
  this reader), keeping the other query parameters. Rejected: prefixing them and
  widening the manifest and `linking.ts` (breaks every install until it updates,
  and needs iOS associated-domain work too).
- T1: inline on the Security screen, not a new screen (fewer screens). Matches
  the web: one device at a time; "sign out everywhere" stays the existing
  logout-all.
- T5 (owner, 2026-11-11), reverses the "one device at a time" half of T1: follow
  ASVS 4.0.3 3.3.4 ("view and (having re-entered login credentials) log out of
  any or all currently active sessions and devices"), so a stolen session cannot
  sign the owner out. Rejected: the button without re-authentication, and
  keeping one device at a time with none. A web bundle from before the deploy
  sends no password and gets the translated CURRENT_PASSWORD_INCORRECT; accepted
  (web deploys with the API).
- T5 web: a social account also gets the optional password field, as two-step
  does: the web cannot tell whether it also set a password, and the API asks for
  one whenever it exists. Rejected: hiding the field.
- T4: the root-path links carry `lang` after their other parameters
  (`?token=..&lang=..`); the middleware keeps the rest of the query in order.
  The invitation email (`/accept-invitation`) stays unprefixed: it is
  English-only HTML and the reader's language is unknown, so a fixed `/en/`
  would override cookie detection for no one.

Noticed, not fixed (third round):

- `auth-redirect.controller` redirects to `/verify-email?status=` with no `lang`
  (a redirect, not an email).
- `email-notification.service` `getPasswordResetTemplate` / `getWelcomeTemplate`
  read `resetLink` / `appLink`, which no caller passes (dead, English-only).
- Mobile receives `lang` as an extra route param on the three app links and
  ignores it; it could switch the app's language.
- `notification-copy.spec.ts` reads mobile files with a fixed `../` count and
  will fail under Stryker (the new `test/helpers/repo-path.ts` fixes that).
- T5 backend: the shared re-authentication is a pure function in
  `auth/utils/recent-authentication.ts`, not a new injectable (no DI churn in
  every TestingModule). A missing sid on end-others is 401 SESSION_EXPIRED. Both
  routes are throttled like two-step setup (5 per 10 minutes).
- T5 mobile: a passwordless account gets no confirm step; a
  CURRENT_PASSWORD_INCORRECT reply (a linked password) then opens the field.
  Success is a toast, failures inline. Prefetch on the tap toward Security, not
  on Profile focus.
- One shared `SESSION_SIGN_OUT_ERROR_CODES` list in `packages/shared`, with
  `SESSION_GONE_ERROR_CODE`, registered in `shared-error-codes.spec.ts`; web and
  mobile both read it.
- T6: a ScrollView with `flexGrow: 1` content and the floating tab bar inset, so
  the state stays centred while it fits and scrolls when it does not (French,
  large font). Rejected: shortening the copy, or hiding the card.
- T7: each card fills its cell (a row's cells stretch to the tallest), points
  pinned to the bottom (`marginTop: 'auto'`). Rejected: `numberOfLines={1}`
  (cuts the French label) and a fixed card height (breaks at large font).

Noticed, not fixed (third round, mobile agent):

- `openapi.json` marks the request body of terminate-session and end-others
  `required: true`, though `{}` is valid.
- Web `reauth-sign-out-form` compares CURRENT_PASSWORD_INCORRECT /
  RECENT_SIGN_IN_REQUIRED as plain strings rather than the shared type.
- `mutate:changed` with STRYKER_SUITE=db: the auth.service dry run passes the
  default 5-minute timeout.

### Third-round review findings (2026-11-11) - one fix wave

Edge cases (lens 1):

- [x] E1 A token without `sid`: its own row reads as another device (needs
      re-auth, no cookie clear, wrong toast).
- [x] E2 The caller's own session inside its rotation grace has no live token:
      `sessionAuthTime` is null and a recent social sign-in gets
      RECENT_SIGN_IN_REQUIRED.
- [x] E3 `endedCount` counts families the list hides (below the revocation
      version, before `lastTokenInvalidation`, stale rotated tokens).
- [x] E4 Session routes throttle per IP (`ThrottlerGuard`), not per user: shared
      NAT budgets; more than 5 single sign-outs hit 429; neither client
      maps 429.
- [x] E5 A wrong `currentPassword` on the session routes does not count toward
      any per-account limit (only per IP, per route).
- [x] E6 `authProvider` missing on the stored user / profile reads as local on
      mobile and web: a passwordless social account must type text the server
      ignores.
- [x] E7 Mobile SESSION_NOT_FOUND closes the step silently; a failed refetch
      leaves the row with no message.
- [x] E8 Mobile: a failed background refetch with cached data shows the stale
      list, no error, no Retry.
- [x] E9 Mobile: the password step has no keyboard avoidance on iOS.
- [x] E10 Orders empty state has no pull-to-refresh (the list has one).
- [x] E11 Web: while one sign-out is pending, the other Terminate / "Sign out
      all" buttons stay enabled and their forms cross-close.
- [x] E12 Web: a refetch that drops the session being confirmed unmounts its
      form with no "already signed out" notice.
- [x] E13 Middleware reads only the first `lang` (`?lang=zz&lang=fr`).

Deletions (lens 2):

- [x] D1 `user.service.ts`: the `findMfaAccount` doc comment now sits above
      `findReauthAccount`.

Claims (lens 3):

- [x] C1 `website-link.ts` and its spec say every email link goes through
      `websiteLink`; the invitation link deliberately does not (Decisions). Make
      the comments say so.
- [x] C2 Web and mobile differ for an account without a password: web opens a
      confirm form with an optional field, mobile signs out on the first tap.
      One behaviour on both: an inline confirm for every account; the field
      shown when the account has a password; for a social account no field, and
      a CURRENT_PASSWORD_INCORRECT reply (linked password) opens it.
- [x] C3 Web maps CURRENT_PASSWORD_INCORRECT / RECENT_SIGN_IN_REQUIRED through
      the two-step list, not `SESSION_SIGN_OUT_ERROR_CODES`: a code added to the
      session list fails only mobile's type-check. Web gets a `Record` over the
      session list.
- [x] C4 The email `providerNotice` sends a social consumer to "your settings on
      our website", a page a consumer does not have. The sender picks the copy
      by role: a consumer is pointed to the app's Security screen only; a
      merchant to the app or the website settings.

Verification gaps (lens 4):

- [x] V1 Web `settings.service` terminateSession / endOtherSessions (path, body)
      are mocked away in every test.
- [x] V2 Mobile `sessionsService` (paths, body, unwrap) has no test.
- [x] V3 Mobile `SecurityScreen` wiring (section present, `passwordExpected`) is
      not asserted.
- [x] V4 The session routes' throttle is not asserted (the HTTP spec skips
      throttling).
- [x] V5 `CurrentPasswordField` MaxLength is not asserted.
- [x] V6 = C1 (invitation link).
- [x] V7 = C3 (web on the shared session list).
- [x] V8 `POST /auth/logout-all` signs out every device with no
      re-authentication: a stolen session can still throw the owner out, which
      undoes T5. Same rule there ("any or all"); the web merchant "Log out all
      devices" button gets the inline confirm.
- [x] V9 `apple-app-site-association` `paths` duplicates `APP_LINK_PATHS` and
      nothing compares them.

## Open questions (third round)

- Resolved (owner, 2026-11-11): in this PR, see T8. Was: `DELETE /auth/me`
  (account deletion) asks for no re-authentication on web or mobile. ASVS treats
  it as a sensitive action. Outside this round's scope; not started.
- T8 (owner, 2026-11-11): account deletion follows the same re-authentication as
  signing devices out. The route stays `DELETE /auth/me` with its body (it
  already took `reason`). An app below the minimum version is refused by
  `AppVersionGuard` before this; an older install above it gets the translated
  CURRENT_PASSWORD_INCORRECT until it updates. Rejected: a new POST route (two
  deletion routes to keep), and recent-sign-in only for every account (weaker
  than the password a local account has).
- Fix wave web (2026-11-11): one re-authentication step on web
  (`security/reauth-step.tsx`) serves the sessions sign-outs, "log out all
  devices" and the delete dialog. A missing provider shows the field but can be
  sent empty (only `local` or a linked password blocks an empty try); rejected:
  required, which locks out a social account with no provider stored. E11
  through `useIsMutating` on one sign-out mutation key (right even when the form
  unmounts mid-request). C4: the role list lives in email-templates; an unknown
  role reads as app only.
- The delete confirm word is the one the label names in the reader's language
  (`security.deleteConfirmWord`: DELETE / SUPPRIMER / حذف), spaces and Latin
  case aside. It was always the English DELETE while fr and ar told the reader
  to type their own word, so the button never enabled for them (found by the web
  agent, an existing bug, fixed here because T8 touches the dialog).
- `.claude/rules/auth-scenarios.md`: the delete row and one paragraph on the
  shared re-authentication.
- Fix wave backend + mobile (2026-11-11): E1 a token without `sid` gets 401
  SESSION_EXPIRED on the session routes (rejected: serving the list with no
  current row). E3 `endedCount` counts only families the list showed just before
  the write. E5 only a non-empty password, for an account that has one, is
  counted; one key covers the session routes, delete and two-step setup, and the
  right password clears it (rejected: counting a missing password, which would
  make C2's first passwordless try cost an attempt). Per-user throttle 5 / 10
  min on terminate-session, end-others, logout-all and DELETE /auth/me. One
  `ReauthConfirmStep` on mobile for devices and delete. 429 mapped by HTTP
  status on both clients.
- The fail-closed Redis wrapper of the two limits is one helper,
  `auth/utils/fail-closed-redis.ts` (it was copied in MfaChallengeService and
  ReauthenticationService).
- Accepted: RTK keeps a thunk's argument in `action.meta.arg`, so the delete and
  login passwords are visible in Redux DevTools in a dev build. Nothing records
  actions in the app (no Sentry Redux enhancer, no logger), nothing persists
  them, and login already worked this way.

Noticed, not fixed (fix wave):

- The two-step change notice's `otherSessions: 'ended'` can count families the
  list hides (same cause as E3, on the two-step path).
- openapi marks the re-auth request bodies `required` although `{}` is valid.

## Fourth round (owner, 2026-11-11): the two "noticed, not fixed" items

- [x] F1 The two-step change answer and email say "other devices signed out"
      only when a session the devices list showed was. Hidden families (expired,
      below the revocation version, before the last invalidation, rotated long
      ago, between a rotation and its next token) still end. Proof:
      `mfa-change-notice.integration.spec.ts` (hidden only, listed + hidden,
      each failing read), red on the old count.
- [x] F2 An email link's `?lang=` reaches the app: `i18n/linkLanguage.ts`,
      applied in `linkingConfig.getStateFromPath` (cold, warm and recovered
      links). Proof: `i18n/__tests__/linkLanguage.test.ts` (every input of the
      rule, the parser's edge cases, through `linkingConfig`).

### Decisions (fourth round)

- F1: one helper, `AuthService.endOtherListedSessions`, for both answers that
  report a sign-out of the other devices (end-others' `endedCount` and the
  two-step `otherSessions`). The list is read before the write; a failed read
  takes the existing fail-closed path (every session ends). Rejected: counting
  rotation-grace families as shown (the list does not show them, and the window
  is milliseconds).
- F2: the app's language belongs to the user (Android per-app language
  preferences), so a link never overrides it. The link's language is used only
  when nothing was picked in Settings (the app is guessing from the device) and
  the text direction stays the same: a change to or from Arabic needs a restart
  (SettingsScreen), which would break the reset or verification the link opened.
  It is not stored: the next launch follows the device; Settings decides.
  Rejected: always switching (overrides a choice, restarts mid-flow); storing it
  (a link becomes a silent setting).
- `LINK_LANGUAGE_PARAM` moved to `packages/shared` (backend `websiteLink`, the
  app). The web middleware keeps a copy so the edge bundle does not pull in the
  shared barrel (CommonJS, not tree-shaken); `middleware-lang-query.test.ts`
  builds its link from the shared name.
- CI on the third-round push (run 43026123099) failed on three things this
  branch either caused or met first, fixed here: `plan.sh` did not run the
  backend for the files `website-link.spec.ts` reads (the AASA and the Android
  manifest; `plan.test.mjs` caught it); backend ESLint ran out of the runner's 2
  GB default heap (`verify.sh` gives that step 4 GB); five new mongoose
  advisories (1 critical, 2 high), fixed by mongoose 8.24.7 inside its major
  (`docs/decisions/dependency-history.md`).
- Backend unit coverage fell under its floor (lines 24.76 / 25, functions 14.83
  / 15): the branch's code is proven by the real-database suites, which the unit
  floor does not count. Owner (2026-11-11) chose unit tests over lowering the
  floor or counting the database suites: unit specs for MfaChallengeService and
  ReauthenticationService over one shared in-memory Redis with the scripts'
  semantics (`test/helpers/failure-window-redis.ts`, the scripts on a real Redis
  stay with the integration specs), and the release step's pure helpers moved
  verbatim to `mfa-secrets-at-rest.forms.ts` with their own unit spec. Each spec
  was mutation-checked by hand.

## Fifth round (owner, 2026-11-11): the last two "noticed" items

- [x] The re-authentication bodies are documented as optional:
      `@ApiBody({     required: false })` on logout-all, terminate-session,
      sessions/end-others, DELETE me and mfa/setup; openapi.json and the
      generated types regenerated. `auth-openapi-request-bodies.spec.ts` builds
      the document from the controller and holds openapi.json to it; the HTTP
      specs send no body at all (with and without a JSON content type).
- [x] The `/verify-email` redirect with no `lang`: the backend
      `GET /auth/verify-email` was removed rather than given a language.

Decisions:

- Owner (2026-11-11) chose removing the GET. Nothing had linked to it since
  April 2026 (`2ea0ef08`: emails link to the website) and its tokens last 24
  hours, so no email could still reach it. It verified and set session cookies
  on a GET, so anything that prefetched the URL used the link up (and a 365-day
  refresh cookie). Rejected: adding the stored language to a redirect nothing
  calls. `authorization.spec.ts` fails if a GET route on that path comes back;
  `docs/security/csrf-design.md` §4.8 notes that step 5 / G1 is closed this way.

Noticed, not fixed:

- The web `/verify-email` page still reads `?status=success|error`, which only
  that redirect produced; the branches are dead now (a hand-typed
  `?status=success` shows a success page without verifying anything).
