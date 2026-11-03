---
status: ready-for-dev
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/web
  type-check && pnpm --filter @foodwaste/web check:design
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

Phase 1 (Google + email) is planned in its own session and branch, from this
file.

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

## Open questions

- Non-blocking - Mobile: App Store guideline 4.8 requires Sign in with Apple in
  the iOS app once it offers another social login.
- Non-blocking - Owner setup before phase 2/3: a Meta developer app (Facebook)
  and an Apple Developer Program membership (Apple). Credentials go to the
  backend's env and the CI secret store, never the repo.
