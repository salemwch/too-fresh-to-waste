---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/web test:ci && pnpm --filter @foodwaste/backend
  test:db
---

## Intent

Two session problems left after the login-redirect fix (2026-10-15): with the
backend down, a signed-in merchant bounced between /login and the dashboard
until the access cookie expired; and a session that ended in one tab (sign-out,
refused refresh, disabled account) reached the other tabs only at their next
request, so they kept showing protected data and the merchant order socket.

## Constraints

- A failed check that says nothing about the session must never end it, and must
  never show the page either.
- Tokens stay in HttpOnly cookies; nothing session-related in JS storage (owner
  preference: no localStorage for app state).
- What a failure means is decided once, for every client, and pinned against the
  real server.

## Tasks & Acceptance

- [x] `classifySessionFailure(status, code)` in `@foodwaste/shared`:
      session-over / suspended / transient. Unit-tested (16 cases).
- [x] The real server's answers fed through it, over HTTP, on a MongoDB replica
      set and Redis (access-token-revocation.integration.spec.ts, "what the
      session's failures mean to a client"): no session, a bad cookie, a
      signed-out cookie, suspended and blocked accounts, and the live control.
- [x] Web: a third session state, `isUnreachable`. AuthGuard shows a retry panel
      (no redirect, no page); it re-checks on a 2/4/8/16/30 s backoff, at once
      on `online` and on the tab coming back into view, and on demand.
- [x] Web: `lib/session-channel` on BroadcastChannel. `endSession` announces
      (unless the end came from another tab), sign-out announces `signed-out`,
      sign-in announces `started`, a token refresh announces `refreshed`
      (replacing the `wfa_tokens_ts` localStorage timestamp). Incoming messages
      are validated against a fixed list.
- [x] Login notice for `signed-out`; panel copy in en / fr / ar.

## Decisions

- 2026-10-16: unreachable is its own state, not "loading forever" and not
  "signed out". Loading forever would hide a down backend behind a skeleton;
  signed out bounced off the edge middleware, which still holds a valid access
  cookie and sends /login straight back.
- 2026-10-16: the automatic re-check lives in the guard's panel, not in the
  provider: only protected pages need it, and an anonymous visitor on a
  marketing page must not poll a down backend.
- 2026-10-16: BroadcastChannel only, no storage-event fallback. Every engine
  this site supports has it; without it a tab simply learns at its next request,
  as before. A bare 403 (no ACCOUNT_INACTIVE code) is transient: it says nothing
  about the session (an app-version gate, a proxy).
- 2026-10-16: the classifier's 403 rule follows the server, which answers a
  refresh for any non-ACTIVE account with 403 ACCOUNT_INACTIVE (suspended and
  blocked alike, both pinned).

## Open questions

None.
