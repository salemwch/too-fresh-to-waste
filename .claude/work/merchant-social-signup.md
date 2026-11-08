---
status: in-progress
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
  base64url. Stored single-use in Redis (`google-nonce:<sha256(nonce)>`, TTL 10
  min) and set as an HttpOnly, Secure, SameSite=Lax cookie `g_nonce` (same
  options as the auth cookies, path `/api/v1/auth`).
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

- [ ] Backend: shared Google token verification + session issue (no copy between
      `signIn` and the merchant sign-up)
- [ ] Backend: nonce endpoint + verification; replay of a consumed nonce is 401
- [ ] Backend: `POST /auth/google/merchant-signup` per the order above; HTTP
      specs on a replica set, red first, each refusal asserts nothing written
- [ ] Backend: merchant `POST /auth/register` transactional, phone required,
      listener creation removed
- [ ] Backend: `GET /geolocation/place-phone`
- [ ] Backend: error codes en / fr / ar, response DTOs, `openapi.json`,
      `assertFetchContract`, `kill-switch-sites.spec.ts` lists the new site
- [ ] Web: `GoogleSignInButton` (GIS script, pop-up mode, nonce from the API,
      locale en / fr / ar), hidden when `googleSignIn` or `googleSignup` is off
- [ ] Web: merchant sign-up identity step; Google path business -> type (+ phone
      only when the listing has none); email path unchanged plus required phone
      prefilled from the listing; expired token re-prompts and resubmits
- [ ] Web: `/login` Continue with Google
- [x] Web: CSP `accounts.google.com/gsi/` (script, frame, connect, style), COOP
      `same-origin-allow-popups`, FedCM left blocked; CSP test updated
- [ ] Web: merchant profile + security pages hide password change for non-local
      accounts
- [ ] Web: keys in en / fr / ar; tests for both paths, errors, flags, RTL
- [ ] Owner: Authorized JavaScript origins on the web OAuth client;
      `NEXT_PUBLIC_GOOGLE_CLIENT_ID` = backend `GOOGLE_CLIENT_ID` on Vercel;
      optional Places quota cap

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

## Open questions

- Non-blocking - Mobile: App Store guideline 4.8 requires Sign in with Apple in
  the iOS app once it offers another social login.
- Non-blocking - Owner setup before phase 2/3: a Meta developer app (Facebook)
  and an Apple Developer Program membership (Apple). Credentials go to the
  backend's env and the CI secret store, never the repo.
