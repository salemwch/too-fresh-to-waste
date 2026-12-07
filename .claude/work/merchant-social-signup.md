---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/web
  type-check && pnpm --filter @foodwaste/web test && pnpm --filter
  @foodwaste/web check:design && pnpm --filter @foodwaste/web check:bundle
---

## Intent

Let a merchant sign up with Google, Apple or Facebook, or with an email and
password, then describe the business in three steps: find it, confirm its type,
confirm how to reach them. More merchants finish sign-up when they do not have
to invent a password or type an address, and a business Google Places does not
know must still be able to join instead of leaving.

## Constraints

- Identity and business are separate facts. A social login proves who the person
  is (often a personal Gmail); the business comes from Places. Nothing about the
  business is read from the identity provider.
- A Google ID token never carries a phone number. A business phone can come from
  Places (when the listing has one) or from the merchant.
- Today `GoogleAuthService.signIn` creates a **consumer** and links into any
  verified account with the same email (case 2). Merchant sign-up must not reuse
  it as is.
- `RegisterDto.businessInfo.googlePlaceId` is required, so a business Places
  does not list cannot register at all.
- A new establishment starts `PENDING` (admin review). Manual businesses ride on
  that review, they do not need a new one.
- Password flows guard on `authProvider !== 'local'`
  (`.claude/rules/auth-scenarios.md`): `updatePassword` already refuses OAuth
  users, but the web merchant profile (`(merchant)/merchant/profile/page.tsx`)
  and security (`security/page.tsx`) pages still show "Change password" to
  everyone.
- No half-created accounts: a social sign-up that stops after the identity step
  must leave nothing in the database.

## Proposed flow (recommendation, not agreed)

0. **Identity**: Continue with Google / Apple / Facebook, or "Use my email"
   (email + password, verified by link as today). Social: keep only the provider
   token on the client; create nothing yet.
1. **Find your business**: Places autocomplete. Prefills name, address,
   coordinates, Places types and the listing's phone. **Not listed?** "Add it by
   hand": name, address, a pin on the map, type. Stored with
   `locationSource: 'manual'` and no `googlePlaceId`; the admin review already
   in place checks it. Under the form, a secondary "Or email us" link (support
   address) for anyone stuck.
2. **Type**: suggested from the Places types, one tap to confirm or change.
3. **Contact**: phone (prefilled from Places when listed) and the business
   contact email (prefilled from the identity, editable: a personal Gmail can
   sign in while orders go to the shop's address).

Submit once: one request carries the identity proof (provider ID token, or
email + password) and the business. The server verifies the token, creates the
merchant and the `PENDING` establishment in one transaction, and signs them in.
A Google ID token lives an hour; if it has expired at submit, the client asks
for the provider again and resubmits, keeping the form.

Social merchants get no "Change password": the profile and security pages say
"You sign in with Google" instead (same for Apple / Facebook).

## Tasks & Acceptance

Phase 1 (Google + email), branch `feat/merchant-google-signup`, web only (the
mobile app has no merchant sign-up). The manual "not listed" business is the
next PR.

### Contract

- `GET /auth/google/nonce` (public, throttled) -> `{ nonce }`: 32 random bytes,
  base64url. Stored single-use in Redis (`google-nonce:<sha256(nonce)>`, TTL 1
  hour, the ID token lifetime; changed from 10 min on 2026-11-08) and set as an
  HttpOnly, Secure, SameSite=Lax cookie `g_nonce` (same options as the auth
  cookies, path `/api/v1/auth`).
- A Google ID token that carries a `nonce` claim is accepted only when the claim
  equals the `g_nonce` cookie AND the Redis entry is consumed (GETDEL) in this
  request. Missing / mismatched / reused -> 401 `GOOGLE_TOKEN_INVALID`. A token
  with no `nonce` claim (the mobile app today) keeps today's behaviour on
  `POST /auth/google`; `POST /auth/google/merchant-signup` requires the nonce.
- `POST /auth/google/merchant-signup` (public, AppVersionGuard + throttle 10 /
  10 min) body `{ idToken, phoneNumber, businessInfo, referralCode? }`
  (`businessInfo` = the existing `BusinessInfoDto`; `phoneNumber` required) ->
  same body and cookies as `POST /auth/google`.
- `GET /geolocation/place-phone?placeId=` (public, throttle 20 / hour / IP) ->
  `{ phoneNumber: string | null }` in E.164. Places API (New) Place Details with
  field mask `nationalPhoneNumber,internationalPhoneNumber` and **no session
  token** (an Enterprise field on the session-closing call bills the whole
  session at Enterprise + Atmosphere). No persistent cache (Google Maps Platform
  terms allow caching place ids only). Google failure ->
  `{ phoneNumber: null }`.
- `POST /auth/register` with `role: merchant`: `businessInfo` and `phoneNumber`
  required; the user and the `PENDING` establishment are created in one
  transaction; `LOCATION_ALREADY_REGISTERED` is answered before any write. The
  `user.registered` listener no longer creates establishments (loyalty keeps
  listening). The `+21600000000` fallback is gone.

### Server order for the Google merchant sign-up

Every refusal happens before any write. `GOOGLE_SIGN_IN` kill switch ->
`assertSignupOpen('google')` -> verify token (audience, `email_verified`, email
present, nonce) -> googleId already on an account: 409 `GOOGLE_ACCOUNT_EXISTS`
-> email on an account: verified, or any role other than merchant: 409
`EMAIL_ALREADY_REGISTERED`; unverified merchant: taken over (below) -> phone
normalised, else 400 `INVALID_PHONE` -> place taken: 409
`LOCATION_ALREADY_REGISTERED` -> transaction: user (merchant, google, ACTIVE,
verified) + establishment (`PENDING`) -> after commit: `user.registered`,
`establishment.created`, tokens, cookies, last login. E11000 inside the
transaction -> 409 with the matching code.

Take-over of an unverified merchant (same as consumer case 3): link googleId,
verified, ACTIVE, `$unset` password, bump `tokenRevocationVersion` +
`lastTokenInvalidation`; its establishment, if still `PENDING`, takes the newly
chosen business; an establishment in any other status -> 409
`EMAIL_ALREADY_REGISTERED`, nothing written.

### Tasks

- [x] Backend: shared Google token verification + session issue (no copy between
      `signIn` and the merchant sign-up)
- [x] Backend: nonce endpoint + verification; replay of a consumed nonce is 401
- [x] Backend: `POST /auth/google/merchant-signup` per the order above; HTTP
      specs on a replica set, red first, each refusal asserts nothing written
- [x] Backend: merchant `POST /auth/register` transactional, phone required,
      listener creation removed
- [x] Backend: `GET /geolocation/place-phone`
- [x] Backend: error codes en / fr / ar, response DTOs, `openapi.json`,
      `assertFetchContract`, `kill-switch-sites.spec.ts` lists the new site
- [x] Web: `GoogleSignInButton` (GIS script, pop-up mode, nonce from the API,
      locale en / fr / ar), hidden when `googleSignIn` or `googleSignup` is off
- [x] Web: merchant sign-up identity step; Google path business -> type (+ phone
      only when the listing has none); email path unchanged plus required phone
      prefilled from the listing; expired token re-prompts and resubmits
- [x] Web: `/login` Continue with Google
- [x] Web: CSP `accounts.google.com/gsi/` (script, frame, connect, style), COOP
      `same-origin-allow-popups`, FedCM left blocked; CSP test updated
- [x] Web: merchant profile + security pages hide password change for non-local
      accounts
- [x] Web: keys in en / fr / ar; tests for both paths, errors, flags, RTL
- [x] Owner: Authorized JavaScript origins on the web OAuth client;
      `NEXT_PUBLIC_GOOGLE_CLIENT_ID` = backend `GOOGLE_CLIENT_ID` on Vercel;
      optional Places quota cap - moved to docs/owner-checklist.md (2026-12-07)

## Decisions

- 2026-11-03 - Plan drafted. Alternatives weighed:
  - Create the account at step 0 with an onboarding state: resumable on another
    device, but leaves half-accounts and adds a state machine. Rejected in
    favour of one submit.
  - "Business not found" as an email to support only: drops the merchant out of
    the funnel and makes the team type the data. Kept only as the secondary
    path.

- 2026-11-03 (owner) - Phone is required at step 3, prefilled from the Places
  listing when it has one. Rejected: optional with a "complete your profile"
  prompt later (the admin review and orders need a number to reach the shop).
- 2026-11-03 (owner) - A business Places cannot find is added by hand (name,
  address, map pin, type) into the existing admin review, with an "Or email us"
  link under the form. Rejected: email-only (merchant leaves the funnel).
- 2026-11-03 (owner) - A provider email that already has a consumer account is
  refused: "sign up with another email". One account, one role. Rejected:
  converting the consumer account (mixes customer history into a business).
- 2026-11-03 (owner) - Providers in order: Google + email first, then Facebook,
  then Apple. Facebook needs a Meta app and its review for the email permission;
  Apple needs an Apple Developer account (Services ID, key, domain check).

- 2026-11-08 (owner) - Phase 1 flow: Continue with Google -> find the business
  -> type -> phone only if the listing has none -> account created. The email
  path stays ("Use my email instead"). The phone comes from the Places listing.
- 2026-11-08 (owner) - The manual "not listed" business is the next PR.
- 2026-11-08 (owner) - An unverified merchant row with the Google email is taken
  over (Google proves the email). Rejected: refusing it (the merchant is stuck
  until they find the old verification email).
- 2026-11-08 (owner) - The email path shares the same transactional create.
  Found: the listener swallowed `LOCATION_ALREADY_REGISTERED`, leaving a
  merchant with no establishment, and stored `+21600000000` without a phone.
- 2026-11-08 - The listing phone is its own Place Details call (Enterprise SKU,
  1,000 free / month then $20 / 1,000), not added to the shared details call: an
  Enterprise field there would bill every consumer address search's session at
  Enterprise + Atmosphere.
- 2026-11-08 (owner: "best practice also for security") - Web Google tokens
  carry a server-issued single-use nonce bound to an HttpOnly cookie, so a
  leaked ID token cannot be replayed within its hour. Mobile tokens (no nonce
  claim) keep today's path on `POST /auth/google`.
- 2026-11-08 - Sign In With Google uses FedCM (the browser-mediated path Google
  recommends); COOP `same-origin-allow-popups` keeps the popup fallback for
  browsers without FedCM. Rejected: `@react-oauth/google` (a dependency for one
  script tag).
- 2026-11-08 - Reverses the FedCM half of the line above. The button's FedCM
  mode is opt-in (`use_fedcm_for_button` defaults to `false`; the non-FedCM
  button keeps working, per Google's fedcm-migration guide), and
  `identity-credentials-get=()` was added on purpose in `6f04aa14` to stop a
  passive Chrome Android FedCM prompt on every page. So the button runs in its
  default pop-up mode, Permissions-Policy is unchanged, and the only header
  changes are the CSP `accounts.google.com/gsi/` entries and COOP
  `same-origin-allow-popups` (site-wide: COOP is per document, and `/login` is
  reached by client-side navigation). Pinned in
  `content-security-policy.test.ts`.
- 2026-11-08 (lead) - Nonce TTL is 1 hour (Redis entry and `g_nonce` maxAge),
  the ID token's lifetime: the web takes the Google credential at step 0 and
  submits after the business steps. Rejected: 10 minutes (expires mid-form).
- 2026-11-08 - Backend built. A nonce is consumed by the first genuine token
  that presents a cookie, accepted or refused (mismatch, unverified email, later
  409), so a refused submit needs a fresh nonce. Refusals before token
  verification (kill switches, validation, a token Google rejects) leave it.
  Redis down -> 503 `SERVICE_UNAVAILABLE` on both nonce routes (fail closed).
  Rejected: consuming only on success (a refused token could be retried).
- 2026-11-08 - Take-over is limited to an unverified merchant still `PENDING`;
  an unverified merchant in any other status (suspended, blocked) is 409
  `EMAIL_ALREADY_REGISTERED`. Rejected: any unverified merchant (the consumer
  case 3 does that, and would reactivate a suspended row). The take-over emits
  no `user.registered` (the original sign-up did) and no `establishment.created`
  when it updates the pending establishment.
- 2026-11-08 - One shared write, `MerchantAccountService.commit` (auth): the
  caller writes the user inside the session, the service writes or replaces the
  establishment, `establishment.created` after commit. It lives in auth and
  imports establishments, against the `Auth must not depend on establishments`
  zone (a lint warning): the transaction has to span both. Rejected: an
  injection token implemented in establishments and wired by a global module
  (more machinery for one call); keeping the `user.registered` listener (not
  transactional, swallowed errors).
- 2026-11-08 - The establishment schema's email check accepted top-level domains
  of 2-3 letters only; now 2-63. With the transactional create, a merchant
  signing up with `owner@shop.store` would have failed outright (before: user
  created, establishment silently missing).
- 2026-11-08 - Merchant `POST /auth/register` without phone or business is a 400
  from validation (RegisterDto, `ValidateIf` on `role: merchant`), with a
  service-level 400 `VALIDATION_FAILED` behind it. `GET /auth/google/nonce` is
  throttled 30 / 10 min per IP.
- 2026-11-08 (lead) - Server order changed: the phone and place checks move
  before the token is verified. New order: `GOOGLE_SIGN_IN` kill switch ->
  `assertSignupOpen('google')` -> phone normalised, else 400 `INVALID_PHONE` ->
  place taken: 409 `LOCATION_ALREADY_REGISTERED` -> verify token (consumes the
  nonce) -> googleId: 409 `GOOGLE_ACCOUNT_EXISTS` -> email checks / take-over ->
  transaction. Neither input check needs the identity, and verifying burns the
  single-use nonce, so a typo'd phone or a taken place used to send the merchant
  back through Google to fix one field. The web keeps the credential on those
  two codes and asks for Google again on `GOOGLE_TOKEN_INVALID`. Supersedes the
  order in "Server order" above and the "later 409" case in the nonce decision:
  only refusals after verification (googleId, email, a lost race) consume it.
- 2026-11-08 (lead) - `POST /auth/google` takes an optional
  `signInOnly: boolean` (the web login page). When true, the two branches that
  are a sign-up (new user, case-3 recovery of an unverified account) answer 404
  `GOOGLE_ACCOUNT_NOT_FOUND` before any write; a googleId match and linking a
  verified account behave as before. It reveals nothing: the verified ID token
  already proves the caller owns the address. Rejected: creating a consumer from
  the login page (a business owner would then hit `GOOGLE_ACCOUNT_EXISTS` on
  merchant sign-up forever). Mobile omits it. A pending privileged account still
  answers `ACCOUNT_INACTIVE`, flag or not.

- 2026-11-09 - Web: `/login` sends `signInOnly: true`. Without it, a business
  owner clicking Google on the login page got a customer account, which then
  blocked that Google address from the merchant sign-up (GOOGLE_ACCOUNT_EXISTS).
  Rejected: no Google on `/login` (a Google merchant could not sign in again).
- 2026-11-09 - Web: the Google button and `GoogleLogin` load through
  `next/dynamic` (ssr: false) with a 40px placeholder: check:bundle showed +30
  KB first-load JS on both pages, mostly `next/script`. Only the login and
  merchant-signup baseline entries moved (+3.9 / +13.4 KB against the code
  before this work).
- 2026-11-09 - Web: the listing's phone is derived, not copied into state: the
  merchant's typed number wins, otherwise the current listing's number (an
  effect that copied it was a lint error and a stale-value risk).
- 2026-11-09 (fix wave) - Event order, as the code does it:
  `establishment.created` first, published by `MerchantAccountService.commit`
  right after the commit (only when it created the establishment, never on a
  take-over), then `user.registered`, emitted by the caller once `commit`
  returns (never on a take-over either). "Server order" above lists them the
  other way round; no listener depends on the order (none of
  `establishment.created` exists).
- 2026-11-09 (fix wave) - Server order now: `GOOGLE_SIGN_IN` switch ->
  `assertSignupOpen('google')` -> phone normalised, else 400 `INVALID_PHONE` ->
  phone held verified by another account: 409 `PHONE_ALREADY_REGISTERED` (as
  `UsersService.create` refuses it; before the token, so the nonce survives) ->
  place taken: 409 `LOCATION_ALREADY_REGISTERED` -> verify token (consumes the
  nonce) -> googleId on an open account: 409 `GOOGLE_ACCOUNT_EXISTS` -> googleId
  on a closed account in its 30 days: 401 `ACCOUNT_INACTIVE` -> email checks; a
  take-over also refuses a locked account (401 `ACCOUNT_LOCKED`, the answer
  `issueSession` gives, so nothing it refuses is found after the commit) and an
  owner with two or more establishments (409 `EMAIL_ALREADY_REGISTERED`) ->
  transaction (a schema refusal there is 400 `VALIDATION_FAILED`, an E11000 409
  by keyPattern). Rejected for the phone: checking inside the transaction (it
  would burn the nonce on a fixable field).
- 2026-11-09 (fix wave) - A closed account keeps its googleId for the restore
  window (the anonymisation unsets it, already so), and the unique index holds
  it. Google sign-in, sign-in only and merchant sign-up answer 401
  `ACCOUNT_INACTIVE` for it, the proven-owner answer of the password sign-in
  (`inactiveAccountError`). Rejected: the password sign-in's own answer for a
  closed row, 401 `INVALID_CREDENTIALS` (`findByEmail` skips closed rows, so it
  never reaches the state check): wrong for a token that proved ownership.
- 2026-11-09 (fix wave) - A take-over writes the Google owner's first and last
  name, and `referredByCode` when the request sends one; without one the old
  row's code is left as it was (the task asked for "when it is sent").
- 2026-11-09 (fix wave) - The establishment email is checked with
  class-validator `isEmail` (what `@IsEmail` runs on the user), not a
  hand-written pattern. Blank address components count as absent. The business
  name already trims before `MinLength` (`@SanitizeText`); a spec now proves it,
  no new Transform.
- 2026-11-09 (fix wave) - `kill-switch-sites.spec.ts` checks each public call
  site, not the file: the gate must be written in the enclosing member before
  the call (decorators count), or that member is private and every
  `this.<member>(` call reaches it. Removing `assertSignupOpen` from
  `merchantSignUp` alone now fails it (it passed before: `signIn` has one).

- 2026-11-09 (owner) - Google sign-in is for customers and merchants only
  (`isPublicRegistrationRole`). Admin, moderator, driver and location_manager
  sign in with their password (and two-step when on); Google refuses them with
  403 `GOOGLE_SIGN_IN_STAFF` before any write. Rejected: allowing staff Google
  with forced two-step (more paths to secure for little gain).
- 2026-11-09 (owner) - Two-step verification stays optional and is enforced on
  every sign-in path (owner's "Option 1"): with it on, password and every Google
  path answer with a challenge and no session; the session comes only from
  `POST /auth/mfa/verify`. The challenge becomes an opaque single-use Redis
  token (5 min, attempt cap, TOTP code replay refused); Redis down fails closed.
  Rejected: removing two-step, and refusing two-step accounts on the web until a
  screen exists (owner: never block a user for turning it on).
- 2026-11-09 - The web gets the code step now, on the login page for both
  password and Google (`MfaCodeForm`); the challenge lives in component state
  only, never in storage. Mobile routes both paths to the existing
  `MFAVerification` screen; the challenge travels in route params, not in the
  persisted auth slice (an old copy is dropped on read).

- 2026-11-09 - Gates on the whole branch: backend `check:all`, full
  `test:db:local` (188 suites, 4884 tests), web test (219 suites, 5475),
  `check:design`, `check:bundle` (89 routes within budget), mobile test (386
  suites, 7701), knip. Status `done`; the owner task (OAuth origins,
  `NEXT_PUBLIC_GOOGLE_CLIENT_ID`) and the open questions below remain.

## Open questions

- Non-blocking - every web route builds about 10 KB over
  `scripts/bundle-baseline.json`, including pages this branch never touched
  (blog, terms); it predates the branch. Find the cause before refreshing the
  whole baseline.
- Non-blocking - security, pre-existing: `GooglePlacesService` logs whole axios
  errors in `getPlaceDetails` and `handleError`; an axios error carries the
  request config, whose headers hold the Places API key. Log status and message
  only, as `getPlacePhone` does. Resolved 2026-11-09 (fix wave): `safeFailure`.
- Non-blocking - security, pre-existing: consumer Google sign-in case 3 recovers
  an unverified account in any status, SUSPENDED included; the merchant
  take-over is limited to PENDING.
- Non-blocking - privacy, pre-existing: `UsersService.create` logs phone
  numbers.

- Non-blocking - Mobile: App Store guideline 4.8 requires Sign in with Apple in
  the iOS app once it offers another social login.
- Non-blocking - Owner setup before phase 2/3: a Meta developer app (Facebook)
  and an Apple Developer Program membership (Apple). Credentials go to the
  backend's env and the CI secret store, never the repo.
- Non-blocking - no screen on web or mobile lets a user turn two-step on (only
  the API: `mfa/setup`, `mfa/verify-setup`). A settings screen is the next step
  for it to be usable.
- Non-blocking - shared `LoginResponse.tokens` (packages/shared auth.types.ts)
  is typed as always present; a challenge has none. Make it optional with the
  generated types when that type is next touched.
- Non-blocking - a merchant take-over stores the referral code but emits no
  `user.registered`, so loyalty never processes that referral.
- Blocking for deploy - the establishment email now validates with
  class-validator `isEmail`; audit stored establishment emails the old regex
  accepted (underscore domain, numeric TLD, local part over 64) before deploy,
  or their next save fails. Resolved 2026-11-10: a read-only audit of production
  found 2 establishments, 0 failing `isEmail`.
- Non-blocking - security: failed two-step codes are capped at 5 per challenge
  plus the IP throttle (10 per 5 min on `/auth/mfa/verify`), with no cap per
  account across challenges. Someone holding the password can ask for new
  challenges from many IPs. Add a per-account failure counter in Redis (NIST SP
  800-63B 5.2.2) in a follow-up.
- Non-blocking - `completeMfaLogin` ignores `rememberMe`: a two-step sign-in
  always gets the default 30-day refresh cookie.
- Non-blocking - `jwt.strategy.spec` and `access-token-revocation` still call
  the challenge an "MFA step token" JWT; the `purpose` guard stays as defence,
  only the names are stale.
- Non-blocking - the line-scoped db mutation run over the two-step service was
  stopped after an hour (135 mutants, one runner) with no survivor list; run it
  once with `STRYKER_SUITE=db mutate:changed` on `mfa-challenge.service.ts`
  alone.
