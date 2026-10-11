---
status: done
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test && pnpm --filter @foodwaste/backend test:db
---

# F2 - revocable access tokens

## Intent

A role change, suspension, deletion, password reset or change, or "log out of
all devices" must take effect on the next request, not when the 15-minute access
token expires. Found during the R-AUTHZ-1 review: `JwtStrategy` returned the
role from the token and ignored the `ver` claim, so a demoted administrator kept
admin access until expiry.

## Constraints

- No extra database round trip: `JwtStrategy.validate` already reads the user on
  every request; that read becomes the source of truth (`.lean()`, minimal
  `.select()`).
- Only access-token-shaped claims authenticate. The MFA step token is signed
  with the same secret (`{ sub, purpose: 'mfa' }`) and must never pass.
- No new error codes (all three locales already carry `SESSION_EXPIRED` and
  `ACCOUNT_INACTIVE`).
- Real-MongoDB HTTP integration tests, red on the current code first.

## Tasks & Acceptance

- [x] Demoted administrator gets 403 on the next request with the same token.
- [x] Password reset, password change, soft delete, suspension: the old access
      token gets 401 on the next request.
- [x] Log out of all devices ends every device's access and refresh tokens,
      including when the request carries a refresh-token cookie; stored refresh
      tokens are marked revoked; a failed revocation is not a 200.
- [x] A token claiming `role: admin` for a consumer gets no admin access (the
      role comes from the account).
- [x] MFA step token, unknown subject, missing or non-numeric `ver`: 401. The
      MFA step token cannot log an account out either.
- [x] Unchanged account: the same token keeps working; email change does not end
      the session (subject is the account id); organisation fields come from the
      account.
- [x] Flows that revoke and re-issue (forced password change, sign-in after a
      revocation, Google recovery) issue tokens that work.
- [x] A refused refresh clears the browser session cookies.
- [x] Gate green; 13 mutations, each caught.

## Decisions

- 2026-10-11: token versioning against the existing `tokenRevocationVersion`
  (token `ver` must equal the account's), checked in the per-request lookup
  already made by `JwtStrategy`. Rejected: Redis deny-list of `jti` (new
  infrastructure, still needs revoke-all); shorter access-token lifetime
  (narrows the window, never closes it).
- 2026-10-11: claims for `req.user` (`role`, `email`, organisation fields) come
  from the account, not the token.
- 2026-10-11: single-device logout keeps revoking only its refresh token; its
  access token still lives until expiry (revoking one device's access token
  needs per-family state, deferred).
- 2026-10-11: WebSocket connections are out of scope here (F2b): they trust
  token claims at connect time and stay open after revocation; fixing that needs
  a disconnect-on-revocation design.
- 2026-10-11: red tests exposed two defects F2 would have turned into immediate
  failures, both fixed here. `forcePasswordChange` issued tokens at the version
  it had just revoked (read before the bump): `incrementTokenRevocationVersion`
  now returns the new version from the same atomic update. The stored
  refresh-token `issuedAt` was cut to whole seconds while
  `lastTokenInvalidation` has milliseconds, so a token issued after an
  invalidation in the same second was refused: `issuedAt` is now full precision.
- 2026-10-11: "log out of all devices" called `logout(userId, cookie)`, which
  revokes only the cookie's token when one is sent, so the web left every other
  device signed in (reproduced). It now calls `logoutAllDevices` (revoke all +
  bump version) and fails the request if that fails.
- 2026-10-11, from the independent review: with access tokens refused within
  their lifetime, the web middleware (which checks only the cookie signature)
  could bounce /login back to the dashboard until the cookie expired. A refused
  refresh (400/401/403) now clears the session cookies server side, for every
  client. Server errors and 429 keep the session.

## Open questions and follow-ups (none blocking)

- Logged-in password change ends every session, including the current one; web
  and mobile show success and are signed out on the next request. Product/UX:
  re-issue tokens for the current device (common practice) needs backend + web +
  mobile changes.
- F2b: WebSocket connect-time check (status, version, role from the account) and
  disconnect on revocation.
- `POST /auth/logout` (`@Public`, expiry ignored by design) still accepts a
  revoked access token and, with no refresh cookie, revokes every refresh token
  of the account (pre-existing). Check `ver` there.
- Refresh for a hard-deleted account answers 404 (`findOneWithTokens`), which
  web and mobile treat as transient, so they never sign out (pre-existing).
  Answer 401.
- `revokeAllUserTokens` swallows its own write errors (pre-existing); the
  version bump is what guarantees revocation.
- Routes with `JwtAuthGuard` on both class and method run the strategy twice:
  two account reads per request (pre-existing, about 21 handlers).
- `AuthService._generateTokens` is dead code that would mint unversioned tokens;
  such tokens are now refused. Remove it.
