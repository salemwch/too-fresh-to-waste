# 0005 - otpauth for two-step codes, in place of speakeasy

- Status: accepted (2026-11-10)
- Spec: `.claude/work/merchant-signup-followups.md`, second round, R2
- Scope: `apps/food-waste-backend` (`auth/services/mfa.service.ts`, the TOTP
  check and the otpauth URL), its specs

## Context

Two-step verification (TOTP, RFC 6238) used `speakeasy` 2.0.0 (with
`@types/speakeasy`). speakeasy's last release is from January 2017 and the
project is unmaintained; it pulls `base32.js` 0.0.1. It also verified codes with
a window of two 30-second steps either side of now, where RFC 6238 section 5.2
recommends at most one step of network delay.

The replacement must keep every stored secret working: they are 160-bit (RFC
4226 section 4) random secrets in RFC 4648 base32 without padding (and, from the
first flow, 256-bit ones of 52 characters), SHA-1, six digits, 30-second steps,
which is what any RFC 6238 library reads.

## Options

Read from npm metadata on 2026-11-10 (`npm view <pkg> time --json`, the
published tarballs) and the GitHub repositories; docs through context7 (ADR
0002: `/hectorm/otpauth`).

1. **otpauth** (hectorm/otpauth, MIT). Latest 9.6.0 (2026-11-02, under two weeks
   old); 9.5.2 published 2026-09-03. Zero open issues (three open pull
   requests). Ships a CommonJS build for Node (`exports.node.require` ->
   `dist/otpauth.node.cjs`) whose only runtime `require` is `node:crypto`; the
   declared dependency `@noble/hashes` 2.4.0 is installed but only the browser
   builds use it. Synchronous API:
   `TOTP.validate({ token, secret, timestamp, window })` returns the step delta
   or null; `Secret.fromBase32`; `new Secret({ size: 20 })`; `TOTP.toString()`
   writes the key URI. HOTP and TOTP per RFC 4226 / 6238, SHA-1 to SHA-512 and
   SHA-3.
2. **otplib** (yeojz/otplib, MIT). Latest 13.6.0 (2026-10-31, under two weeks
   old); 13.5.0 published 2026-08-21. Zero open issues. Version 13 is six
   `@otplib/*` packages plus `@noble/hashes` ^2.2.0 and `@scure/base` ^2.2.0;
   its CommonJS build `require`s `@noble/hashes/*.js`, which is ESM-only in
   version 2. Node 24 can `require()` it, Jest cannot without adding the noble
   packages to `transformIgnorePatterns`.
3. **Keep speakeasy**: no change, an unmaintained crypto dependency and a wider
   window than the RFC recommends.

## Decision

Option 1, `otpauth` **9.5.2**, pinned exactly as a backend dependency (9.6.0 is
under the two-week minimum). It runs on Node's own crypto in the backend, is one
package where otplib is eight, and loads in Jest and Nest without configuration.
`speakeasy` and `@types/speakeasy` are removed; `qrcode` stays (otpauth writes
the URI, not the image).

Settings, all in `mfa.service.ts`:

- window: one step either side (`TOTP_WINDOW = 1`);
- secrets: 20 random bytes (160 bits), base32, as before, so stored secrets
  carry over unchanged. The library only ever sees the base32 secret: how it is
  stored (plaintext, or AES-256-GCM sealed once `MFA_SECRETS_AT_REST` is on) is
  `auth/utils/mfa-secret-vault.ts`, outside this decision (see `auth/auth.md`).
  Secrets stored before in other base32 shapes (52 characters from the first
  flow, lower case, `=` padding) still verify; an empty one, which otpauth would
  take as an empty key, matches nothing;
- SHA-1, 6 digits, 30 seconds (the RFC defaults every authenticator app reads);
- issuer `Too Fresh To Waste`; the URI label stays exactly what speakeasy wrote,
  `Too%20Fresh%20To%20Waste%3A<email>` as one path segment
  (`issuerInLabel: false` with the full label), and the query now also states
  `algorithm`, `digits` and `period`.

The used-code mark (`MFA_USED_CODE_TTL_SECONDS`) stays 150 seconds: a code now
verifies for 90 seconds, and a mark longer than that only refuses a code that no
longer verifies, while it keeps a code accepted by the version before the deploy
refused by the one after it.

## Consequences

- `auth/services/__tests__/mfa-totp.spec.ts` proves a secret made with the old
  speakeasy settings (the RFC 6238 Appendix B seed in base32) verifies the RFC's
  own codes, accepts the codes of steps -1, 0 and +1 and refuses -2 and +2, and
  that the URI label is unchanged.
- A phone clock more than 30 seconds off now fails where it passed before; the
  per-account limit (ten wrong codes in 15 minutes) and the backup codes are the
  way back in.
- `pnpm audit --audit-level=high` exits 0 after the change.
