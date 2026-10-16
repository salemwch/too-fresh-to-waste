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
- [x] Back-in-view re-check in AuthProvider for what the channel cannot reach
      (auth-provider.test.tsx, "a signed-in tab coming back into view"; each
      guard mutation-checked).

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
- 2026-10-16 (follow-up): a signed-in tab re-checks its session when it comes
  back into view (`visibilitychange`, at most once per 30 s since the server
  last confirmed it) and on a restore from the back/forward cache (always). The
  channel still carries the instant signals; this covers what it cannot reach: a
  tab that missed the message, a session ended on another device or by an admin,
  and a browser without BroadcastChannel (none in the targets: Chrome 93,
  Firefox 94, Safari 15.4, Edge 93 all have it). Rejected: a localStorage
  `storage`-event fallback, which is dead code for every target browser, writes
  app state to storage (owner preference: none), and still misses sessions ended
  outside this browser. `focus` was rejected as a trigger for the same reason
  TanStack Query v5 dropped it: it fires for dialogs and devtools. The re-check
  is quiet: a transient failure changes nothing on a page already showing, only
  a refused session ends.
- 2026-10-16 (adversarial review of the above, four lenses): fixed what it
  found. A re-check that returns another account (someone signed in elsewhere
  while this tab slept) reloads the page instead of merging profiles: only a
  fresh load drops the old account's cache, establishment and order socket. The
  answer of a session that ended while its check was out is ignored. The 30 s
  gap counts from the last attempt, answered or not, so an outage does not cost
  a request per tab switch; a clock set back still checks. One GET /auth/me is
  shared by the load check, the re-check and the after-refresh re-read. A
  sign-out is marked before POST /auth/logout, and endSession stays quiet during
  one, so a request refused in that window is not announced to the other tabs as
  "expired". The header/footer link check reads every link form (JSX attribute,
  ternary, template) and never counts the catch-all 404.
- 2026-10-16: not done, on purpose. A signed-out tab does not re-check when it
  comes back (anonymous visitors would cost two requests per return, and there
  is nothing to protect). `focus` without a visibility change (two windows side
  by side) is not a trigger; the 13-minute refresh and the next request still
  catch it.

## Open questions

None.
