---
status: draft
scope: cross-app
gate: pnpm --filter @foodwaste/backend check:all && pnpm type-check
---

# CSRF protection - design and repository audit

**Status: DRAFT - revised by the design-readiness review of 2026-10-10 (§8),
awaiting design approval. Nothing in this document is implemented.**

|                   |                                                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline audited  | `integration/stabilization` @ `785de04e943940599ce5f2785c834c219a280834` (built on `master` @ `8423472e`; includes `fix/snyk-code-findings` @ `8fd84c8f` and the seven fix branches)     |
| Branch            | `feat/csrf-protection`, created at that exact commit                                                                                                                                     |
| Stack (installed) | NestJS 11.2.7, Express 4.22.1, passport-jwt 4.0.1, cookie-parser 1.4.7, Helmet 8, Socket.IO 4.8.3, React Native 0.87.1, Next.js 15                                                       |
| Method            | Source read at the baseline commit. Library behaviour read from the installed source in `node_modules`, not from memory. External behaviour from the official documentation cited in §7. |

Every finding is marked **[verified]** (read in source at the baseline),
**[docs]** (from cited official documentation) or **[unverified]** (deployment
fact the repository cannot prove). Nothing marked unverified may be relied on
until it is confirmed.

---

## Summary

- **There is no CSRF protection today.** `CsrfGuard` exists but is never
  registered (`APP_GUARD` appears nowhere; the class is referenced only by its
  own file). No web or mobile code requests a CSRF token or sends one.
  Cookie-authenticated browser requests are protected only by `SameSite=Lax` and
  the CORS allowlist. **[verified]**
- **`SameSite=Lax` does not cover the realistic threat.** Lax stops cross-_site_
  requests, not cross-_origin_ same-site ones. In the documented direct
  deployment (`api.toofreshtowaste.com` called from `toofreshtowaste.com`) any
  page on any `*.toofreshtowaste.com` host can make the victim's browser send
  authenticated writes. OWASP is explicit that SameSite is defence in depth, not
  protection. **[verified + docs]**
- **Two GET routes change state.** `GET /auth/verify-email` verifies an account
  _and issues session cookies_ - a login-CSRF vector no token can protect,
  because it is a link. `GET /payments/webhook/konnect` is a provider callback.
  **[verified]** The link actually emailed today is the **web page**
  `WEB_FRONTEND_URL/verify-email?token=` (`email.service.ts:159`), which
  **auto-submits** `POST /auth/verify-email` on page load
  (`verify-email/page.tsx:57-87`) and is logged in by the cookies that POST
  sets: the same login-CSRF and link-scanner exposure, through a POST. §4.8
  fixes both.
- **Mobile is not affected by CSRF and must not be broken.** Every mobile build
  in the repository history sends a Bearer token and never stores or sends
  cookies (axios default `withCredentials: false` maps to `CookieJar.NO_COOKIES`
  on Android and `HTTPShouldHandleCookies = NO` on iOS). Mobile refresh sends
  the token in the body. **[verified in source; which builds are installed in
  the field is unverified]**
- **Recommendation.** Session-bound signed tokens (OWASP signed double-submit,
  bound to the existing refresh-token `familyId`), constant-time comparison, a
  dedicated `CSRF_SECRET`, plus Fetch Metadata and exact-Origin checks; enforced
  by one global guard keyed on _which credential actually authenticates the
  request_. Implemented in-house rather than with `csrf-csrf` 4.0.3, whose
  published 4.0.3 build compares HMACs with `===` (§4.6). Roll out behind
  `CSRF_MODE=report` only for the web-first deploy window, then `enforce`.
- **Separate, urgent, not CSRF:** the public `POST /users` accepts any
  `UserRole`, including admin, from an anonymous caller (§6.4 R-AUTHZ-1). It
  needs its own fix and must not wait for this design.

---

## 1. Audit of the current authentication and CSRF implementation

### 1.1 The existing guard is dead code [verified]

| Fact                                                       | Evidence                                                                                                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No global guard is registered at all                       | `grep APP_GUARD src` returns nothing. Authentication is opt-in per controller/route via `@UseGuards(JwtAuthGuard)`; `test/security/route-inventory.ts:8-13` documents the same |
| `CsrfGuard` is never used                                  | Referenced only in `src/auth/guards/csrf.guard.ts` itself; not in any module's `providers`, not in any `@UseGuards`                                                            |
| `CsrfService` is registered but only issues tokens         | `src/auth/auth.module.ts:28,68`; used solely by `GET /auth/csrf-token` (`src/auth/auth.controller.ts:830`)                                                                     |
| No client calls the token endpoint or sends `x-csrf-token` | No match for `csrf` in `apps/web/src` or `apps/mobile/src` outside comments and a font file                                                                                    |

Behaviour of the guard _if_ it were registered, for the record, because none of
it should be kept as-is:

| Location                                 | Behaviour                                                              | Problem                                                                                                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `csrf.guard.ts:56`                       | Skips `GET`, `HEAD`, `OPTIONS`                                         | Correct for safe methods, but the two state-changing GETs (§1.6) would pass                                                                                                     |
| `csrf.guard.ts:62`                       | Skips any request whose `Authorization` header _starts with_ `Bearer ` | Exempts on the header's presence, not on what authenticated. `Bearer ` with no token fails passport's header parse and falls through to cookie auth (§1.3), so this is a bypass |
| `csrf.guard.ts:68`                       | Mints a cookie on `GET`                                                | Unreachable: `GET` already returned at line 56                                                                                                                                  |
| `csrf.guard.ts:81-94`                    | Accepts the token from header **or** request body field `csrfToken`    | A body field is reachable by a plain HTML form; only a custom header forces a CORS preflight (OWASP, custom request headers)                                                    |
| `csrf.guard.ts:141,159`                  | `!==` on token and on HMAC                                             | Not constant-time (OWASP requires a constant-time digest comparison)                                                                                                            |
| `csrf.guard.ts:38`, `csrf.service.ts:20` | `CSRF_SECRET ?? JWT_SECRET`                                            | Falls back to the JWT signing key                                                                                                                                               |

### 1.2 `/auth/csrf-token` and the token itself [verified]

| Property          | Current                                                                                                                       | Assessment                                                                                                                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generation        | `HMAC-SHA256(secret, "<ms timestamp>:<16 random bytes hex>")`, token `"<ts>:<rand>:<hmac>"` (`csrf.service.ts:23-38`)         |                                                                                                                                                                                                                                                                  |
| Delivery          | Response body `{ token, expiresAt }` **and** cookie `__Host-csrf-token` / `csrf-token` (`auth.controller.ts:830-850`)         | Body delivery is right; the cookie is unnecessary once the token is session-bound (§4.4)                                                                                                                                                                         |
| Cookie attributes | `httpOnly: true`, `secure` in production, `sameSite: strict` in production / `lax` in dev, 1 h (`auth.controller.ts:841-846`) | Made HttpOnly in commit `a7de7313`                                                                                                                                                                                                                               |
| Binding           | **None.** Timestamp + random only                                                                                             | **Classification: signed double-submit _without_ session binding.** OWASP requires the HMAC to bind a session-dependent value; an attacker can mint a valid token for themselves and, wherever they can write a cookie, pair it with the victim's session (§1.8) |
| Validation        | Header/body token must equal cookie, HMAC must verify, age <= 1 h (`csrf.guard.ts:138-172`)                                   | Non-constant-time; no session check                                                                                                                                                                                                                              |
| Expiry / rotation | 1 h fixed (`csrf.service.ts:15`); never rotated on login, logout or refresh                                                   |                                                                                                                                                                                                                                                                  |
| Cache headers     | Not set on the token response                                                                                                 | Must be `Cache-Control: no-store`                                                                                                                                                                                                                                |

**Is a separate CSRF cookie needed?** Not for authenticated requests once the
token is bound to the session: the server already holds the session identity
(from the verified access token), so it can recompute and compare the HMAC
itself - a stateless synchronizer token. A cookie is needed only _before_ login,
and then it should hold a pre-session id, not the token (§4.4).

### 1.3 How the authentication guard picks a credential [verified]

`JwtStrategy` (`src/auth/strategies/jwt.strategie.ts:31-42`) extracts with
`ExtractJwt.fromExtractors([fromAuthHeaderAsBearerToken(), cookie])`. Read in
the installed passport-jwt 4.0.1:

- `fromExtractors` returns the **first truthy** token
  (`node_modules/passport-jwt/lib/extract_jwt.js:75-87`).
- `fromAuthHeaderWithScheme` parses the header with `/(\S+)\s+(\S+)/`
  (`lib/auth_header.js:3`) and matches the scheme case-insensitively
  (`extract_jwt.js:53-66`).

| Request                                                                                                                            | Credential used | Result                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid `Bearer <jwt>` + any cookies                                                                                                 | Bearer          | Authenticates; cookies ignored                                                                                                                      |
| **Invalid** but well-formed `Bearer <garbage>` + valid cookies                                                                     | Bearer          | **401, no cookie fallback** (the first extractor returned a token; verification fails)                                                              |
| **Malformed** header that fails the parse (`Bearer` or `Bearer ` with no value) or uses another scheme (`Basic x`) + valid cookies | **Cookie**      | Authenticates via cookie. A request _carrying_ an Authorization header is cookie-authenticated - the reason a presence check cannot decide the mode |
| `Bearer a b c`                                                                                                                     | Bearer (`a`)    | The regex matches `Bearer a`; `a` fails verification, so 401                                                                                        |
| No header + cookies                                                                                                                | Cookie          | Authenticates via cookie                                                                                                                            |

`JwtAuthGuard` (`src/auth/guards/jwt-auth.guard.ts:25-42`): on `@Public()`
routes it tries to authenticate and swallows failure, so `req.user` may be
populated from a cookie on public routes. Two public writes carry this
(`POST /users`, `POST /organizations/invitations/accept`); both handlers read
only the body, so neither relies on cookie identity today.

`JwtRefreshStrategy` (`src/auth/strategies/jwt-refresh.strategie.ts:21-31`)
reads the refresh cookie only; `JwtRefreshGuard` is registered
(`auth.module.ts:97`) but `POST /auth/refresh` does not use it - the handler
reads the token itself (§1.5).

### 1.4 Cookies, per environment [verified in code; deployed values unverified]

`CookieSecurityUtil.getSecureOptions`
(`src/common/utils/cookie-security.util.ts:73-100`):

|                       | Production (`NODE_ENV=production`)                                                                            | Development                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Names                 | `__Host-access_token`, `__Host-refresh_token`, `__Host-session_id`, `__Host-csrf-token` (`:32-39`)            | unprefixed                                                       |
| `HttpOnly` / `Secure` | true / true                                                                                                   | true / false                                                     |
| `SameSite`            | `lax`                                                                                                         | `lax`                                                            |
| `Path`                | `/` for all (forced by `__Host-`), so **the refresh token travels on every request**                          | refresh: `/api/v1/auth/refresh`                                  |
| `Domain`              | absent (host-only, required by `__Host-`)                                                                     | `COOKIE_DOMAIN` if set - can widen cookies to sibling subdomains |
| Lifetimes             | access 15 min; refresh 30 d, 365 d with remember-me (`auth.controller.ts:1108-1111`); session 365 d (`:1127`) | same                                                             |

Two related defects found during the audit (not CSRF, recorded so they are not
lost):

- **The session cookie is never readable.** It is set `signed: true`
  (`cookie-security.util.ts:171`), and cookie-parser 1.4.7 moves signed cookies
  to `req.signedCookies` and **deletes them from `req.cookies`**
  (`node_modules/cookie-parser/index.js:163-177`). `auth.controller.ts:560`
  (logout) and `:725` (`isCurrentSession`) read `req.cookies[SESSION_ID]`, so
  logout never destroys the session record and no session is ever "current". It
  also rules the session cookie out as the CSRF binding value (§4.4).
- `GET /auth/verify-email` sets a **365-day** refresh cookie regardless of
  remember-me (`src/auth/auth-redirect.controller.ts:84-90`), while login uses
  30 days by default.

### 1.5 Login, refresh and logout [verified]

| Route                                                                                          | Reads                                                            | Issues                                                                                                                                           | Notes                                                     |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `POST /auth/login` (`:241`), `google` (`:338`), `mfa/verify` (`:962`), `verify-email` (`:176`) | body                                                             | **cookies for every client** via `setAuthCookies` (`:198,325,363,1008`) **and** tokens in the body                                               | Mobile receives `Set-Cookie` but cannot store it (§2.3)   |
| `POST /auth/register` (`:92`)                                                                  | body                                                             | **nothing**: no `@Res`, no cookies, no tokens; `auth.service.ts:228-233` returns `{ success, message, user }` and tells the user to verify first | Corrected by the review: not session-issuing (N1, not L1) |
| `POST /auth/force-password-change` (`:915`)                                                    | Bearer or cookie                                                 | tokens in the body only (`auth.service.ts:1100`), no cookies                                                                                     | P1; a cookie client keeps its old cookies                 |
| `POST /auth/refresh` (`:439`)                                                                  | `body.refreshToken ?? cookie ?? req.user` (`:487-495`)           | cookies (`:522`) + body                                                                                                                          | `@Public`; body = mobile, cookie = web                    |
| `POST /auth/logout` (`:552`)                                                                   | session + refresh cookies (`:559-566`), optional Bearer (`:567`) | clears cookies                                                                                                                                   | `@Public`; session lookup broken (§1.4)                   |
| `GET /auth/verify-email` (redirect controller)                                                 | `?token=`                                                        | **access + refresh cookies** (`auth-redirect.controller.ts:73-91`), then 302                                                                     | State-changing GET that logs the browser in               |

The refresh-token payload carries a **`familyId`** that is fresh per login and
**preserved across refresh rotations**
(`src/auth/services/token.service.ts:124`, `existingFamilyId ?? uuidv4()`); the
access-token payload (`:142`) does not carry it. Every live issuance path goes
through `generateTokenPair` (`auth.service.ts:272,530,599,977,1100`;
`google-auth.service.ts:158`); the only other signer,
`auth.service.ts:1041 _generateTokens`, has no callers.

`familyId` lifecycle, as the binding value in §4.4 depends on it (review
2026-10-10):

| Step          | Evidence                                                                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin        | `uuidv4()` on the server (`token.service.ts:124`) for every new login path (`auth.service.ts:272,530,599,1100`, `google-auth.service.ts:158` pass no family). 122 random bits; never derived from any request input                               |
| Carried       | Inside the refresh JWT signed with `JWT_REFRESH_SECRET` (`:153-160`) and in the `RefreshToken` record (`:172-181`). Not in the access JWT today (`:142-151`)                                                                                      |
| Refresh       | `refreshTokens` passes `validationResult.familyId` from the **database record**, not from the request (`auth.service.ts:977-983`, `token.service.ts:410-417`), so a session keeps one `familyId` for its whole life                               |
| Reuse / theft | Reuse of a rotated token whose child was used revokes the family (`token.service.ts:301-316`, `revokeFamilyTokens :525`); fixation and compromise flags also kill it (`:360-395`)                                                                 |
| Logout        | Single-session logout revokes only the presented refresh token through `rotateToken` (`auth.service.ts:1007-1029`, `token.service.ts:441-460`); with no child it is rejected afterwards (`:317-328`). No refresh is possible in that family again |
| Access tokens | **Not revocable.** `JwtStrategy.validate` checks only `status === ACTIVE` (`jwt.strategie.ts:49-54`) and ignores the `ver` claim, so an access JWT stays valid until `exp` (15 min) after logout. Recorded in §6.4; it bounds §4.4's guarantees   |
| Exposure      | `familyId` is readable by anyone holding the refresh JWT (base64 payload). That is acceptable: it is a binding value, not a secret - the HMAC key is the secret                                                                                   |

### 1.6 State-changing GET routes [verified]

Found by scanning every GET handler body for writes, then reading each
candidate:

| Route                                                | Writes                                                                                                                                                            | Verdict                                                                                                                                                                                                         |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/verify-email`                             | verifies the account, sets session cookies                                                                                                                        | **State-changing; login CSRF**                                                                                                                                                                                  |
| `GET /payments/webhook/konnect`                      | settles an order payment                                                                                                                                          | **State-changing; provider callback** (§3.1)                                                                                                                                                                    |
| `GET /auth/csrf-token`                               | sets the CSRF cookie                                                                                                                                              | Cookie only; no business state                                                                                                                                                                                  |
| `GET /subscriptions/verify`                          | none - `handlePaymentCallback` only reads Konnect and the establishment (`src/subscription/services/subscription.service.ts:230-248`)                             | Not state-changing. **Separate finding:** it returns another merchant's establishment id for any known `paymentRef` (no ownership check)                                                                        |
| `GET /api/auth/silent-refresh` (Next.js, web origin) | server-to-server `POST /auth/refresh`, forwards Set-Cookie                                                                                                        | **State-changing GET on the web** (refresh rotation) (§2.2)                                                                                                                                                     |
| `GET /[locale]/verify-email?token=` (web page)       | none itself, but its `useEffect` **auto-POSTs** `/auth/verify-email` on load (`apps/web/src/app/[locale]/(auth)/verify-email/page.tsx:57-87`), which sets cookies | **Effectively state-changing on page load**: login CSRF by link and token consumption by JS-executing link scanners (§4.8). This page, not the backend GET, is what the email links to (`email.service.ts:159`) |

### 1.7 CORS, proxy and headers [verified in code; configured values unverified]

|                    | Evidence                                                                                                                                                                                                    |                                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CORS               | `src/main.ts:397-422`: origins from `CORS_ORIGINS` (comma list, `regex:` entries supported at `:401`); `credentials: true`; `allowedHeaders: Content-Type, Authorization, X-Requested-With, Accept, Origin` | **No CSRF header is allowed** - in direct mode a custom `X-CSRF-Token` would fail preflight                                                                            |
| Production origins | `CORS_ORIGINS` is required in production (`src/config/env.validation.ts:126`); its value is a Render secret (`render.yaml:146`)                                                                             | **[unverified]** - whether it holds exact origins or a permissive `regex:`                                                                                             |
| Trust proxy        | `main.ts:181`: loopback, linklocal, uniquelocal                                                                                                                                                             |                                                                                                                                                                        |
| Helmet             | `main.ts:13,230`                                                                                                                                                                                            | CSP; unrelated to CSRF                                                                                                                                                 |
| Socket.IO          | `src/websocket/websocket.gateway.ts:23-45` same origin list; handshake accepts the access-token **cookie** as last fallback (`src/websocket/socket-session.service.ts` `extractToken`)                      | Socket.IO `cors` governs long-polling only; a WebSocket upgrade is not subject to CORS. **Cross-site WebSocket hijacking risk** - out of HTTP-CSRF scope, listed in §6 |

### 1.8 The deployment question this design cannot settle [unverified, conflicting evidence]

| Mode       | Browser calls                                                                        | Cookies set for                       | Origin seen by the API                                | `Sec-Fetch-Site` seen        |
| ---------- | ------------------------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------- | ---------------------------- |
| **Direct** | `https://api.toofreshtowaste.com/api/v1` (cross-origin, same-site)                   | `api.toofreshtowaste.com` (host-only) | `https://toofreshtowaste.com`                         | `same-site`                  |
| **Proxy**  | `/api/v1` on the web origin, rewritten by Vercel (`apps/web/next.config.*` rewrites) | `toofreshtowaste.com` (first-party)   | `https://toofreshtowaste.com` _if Vercel forwards it_ | `same-origin` _if forwarded_ |

The repository contradicts itself:

- `next.config` comment: "Direct mode (current - no Vercel rewrite needed)".
- `apps/web/src/middleware.ts:40-48,67,174` reads `__Host-access_token` /
  `__Host-refresh_token` **on the web origin**. In direct mode those cookies are
  host-only to the API host and never reach the web origin, so authenticated
  routing would not work. The middleware only works in proxy mode.
- `NEXT_PUBLIC_API_URL` is a Vercel project environment variable: Vercel builds
  the web from GitHub (it was a CI secret in the removed `deploy-web.yml`).

**Blocking for implementation, not for review:** the deployed
`NEXT_PUBLIC_API_URL`, and in proxy mode whether Vercel's rewrite forwards
`Origin` and `Sec-Fetch-*` unchanged, must be confirmed. The design below works
in both modes; the allowlist values differ (§4.3).

---

## 2. Client behaviour

### 2.1 Web: one chokepoint, two bypasses [verified]

- `apps/web/src/lib/api-client.ts:18-27`: one axios instance,
  `baseURL = NEXT_PUBLIC_API_URL`, `withCredentials: true`. **116**
  state-changing calls (`post/put/patch/delete`) go through it, across 13 files
  in `src/services/`.
- **Bypass 1:** reactive refresh, `api-client.ts:143`,
  `axios.post(.../auth/refresh, {}, { withCredentials: true })` on a bare axios
  instance.
- **Bypass 2:** `apps/web/src/components/sections/EnterpriseForm.tsx:28`,
  `fetch` to the public `/enterprise/inquiry`. In proxy mode `fetch` sends
  same-origin cookies by default.
- No server actions (`'use server'`) exist.

### 2.2 Next.js server-side code that forwards user cookies [verified]

- **`apps/web/src/app/api/auth/silent-refresh/route.ts:35-107`**: `GET` handler
  reached by a middleware redirect (`middleware.ts:174-178`). It forwards the
  browser's entire `Cookie` header to `POST {BACKEND}/auth/refresh`
  server-to-server (`:51-60`) and copies back `Set-Cookie`. The backend sees
  **cookies with no `Origin`, no `Sec-Fetch-*` and no token**, so it cannot be
  distinguished from a forged request. It must be redesigned, not exempted
  (§4.5).
- `apps/web/src/app/api/newsletter/route.ts`: calls Brevo, not this API, so it
  forwards no user session. Its own origin check (`:101-103`) rejects a foreign
  `Origin` but **allows a missing one** (`if (origin && origin !== SITE_URL)`),
  which OWASP advises against. Out of scope here; listed in §6.4.
- `src/app/[locale]/(admin)/layout.tsx:48-60`: reads a UI cookie only.

### 2.3 Mobile [verified in source; field builds unverified]

| Concern                  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary requests        | `apps/mobile/src/services/apiClient.ts:164-174` axios instance (no `withCredentials`), `Authorization: Bearer` from Keychain (`:236`)                                                                                                                                                                                                                                                                    |
| Login / refresh / logout | `apps/mobile/src/features/auth/services/authService.ts:98-110` bare axios (no `withCredentials`); refresh sends `{ refreshToken }` in the **body** (`:317-321`, via `session.thunks.ts`); logout sends Bearer (`:328-338`)                                                                                                                                                                               |
| Cookies                  | axios default `withCredentials: false`. React Native 0.87.1: Android installs `CookieJar.NO_COOKIES` when `!withCredentials` (`node_modules/react-native/ReactAndroid/.../network/NetworkingModule.kt:371`); iOS sets `HTTPShouldHandleCookies = withCredentials` (`Libraries/Network/RCTNetworking.mm:319`). **Mobile never stores or sends cookies**                                                   |
| Browser signals          | Native requests carry no `Origin` and no `Sec-Fetch-*` (both are set only by browsers and cannot be set by page script)                                                                                                                                                                                                                                                                                  |
| Client-supplied flags    | `X-Platform: mobile`, `X-App-Version`, `User-Agent` - spoofable; **never a security boundary**                                                                                                                                                                                                                                                                                                           |
| History                  | `git log -S withCredentials -- apps/mobile` is empty: no mobile code in this repository's history ever enabled cookies                                                                                                                                                                                                                                                                                   |
| Released builds          | Version is injected at build (`android/app/build.gradle:141-142`, `VERSION_NAME`); the repo has one tag and no release-to-commit mapping. **Which builds are installed is unverified.** Every build _from this history_ behaves as above, assuming earlier React Native versions had the same `NO_COOKIES` branch (true for the versions in history to the author's knowledge, but not re-read for each) |

**Compatibility consequence.** A rule that requires CSRF only when a request
_relies on a cookie credential_ or _carries browser signals_ leaves every mobile
request untouched, without detecting the client. §4.1 is built on that.

---

## 3. Route inventory

Generated from the repository's own AST route walker
(`test/security/route-inventory.ts`, `collectRoutes()`), the same source
`test/security/authorization.spec.ts` uses, so the two cannot disagree. **463
routes in 58 controllers; 234 state-changing (140 POST, 61 PATCH, 23 DELETE, 10
PUT) plus the 2 state-changing GETs = 236 rows.** Current CSRF behaviour is
"none" for every row: the guard is not registered.

### Policies (the "Proposed" column)

| Code   | Policy                                                                                                                                                                                                                                                       | Rows                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| **P1** | Cookie-authenticated write: browser-origin check + session-bound token. A request authenticated by a valid Bearer passes with no token                                                                                                                       | 205                                                                     |
| **L1** | Session-issuing (login family): when the request carries browser signals or any cookie, require the origin check + a **pre-session** token; issue cookies **only** to requests that passed. Signal-free requests (mobile) get body tokens and **no cookies** | 4 (login, google, mfa/verify, verify-email; `register` corrected to N1) |
| **R1** | Refresh: body token = no CSRF (attacker cannot know it), no cookies issued; cookie token = origin check + a token bound to the refresh cookie's `familyId` **or** a pre-session token (§4.4 step 5)                                                          | 1                                                                       |
| **N1** | No session read or issued: no CSRF token. The global origin rule still rejects cross-site browser writes that carry cookies                                                                                                                                  | 21                                                                      |
| **W1** | Provider webhook: no cookie credential relied on; `payment_ref`/payload untrusted; verified server-to-server; idempotent. **No exemption decorator needed** - the guard never requires a token where no cookie credential is relied on (§3.1)                | 3                                                                       |
| **G1** | State-changing GET issuing a session: the GET becomes side-effect free and only redirects to the web confirmation page (§4.8)                                                                                                                                | 1                                                                       |
| **X1** | Explicit, documented exemption                                                                                                                                                                                                                               | 1 (`POST /csp-report`)                                                  |

### 3.1 The Konnect payment callback [verified + docs]

| Question                             | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Provider contract                    | Konnect documents the webhook as a **GET** ("URL for payment notification (GET request)") **[docs]**. Not converted to POST                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `silentWebhook`                      | `true` for every payment the code initiates (`src/subscription/services/konnect.service.ts:120`; the order flow passes URL overrides only, `src/payments/services/konnect-order.service.ts:106-108`). Konnect: "If true, calls webhook without redirecting payer" **[docs]** - the payer's browser goes to `successUrl` (an app deep link for orders), **not** to the webhook. Whether the configured Konnect account honours this is **[unverified]**                                                                                                                                                                               |
| Can it authenticate through cookies? | It is `@Public` under `JwtAuthGuard` (`src/payments/payments.controller.ts:366-385`); the guard may populate `req.user` from a cookie, but the handler takes only `payment_ref` and never reads `req.user`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `payment_ref` untrusted              | Length-checked (`:374`), then only used as a lookup key: `handleOrderWebhook` fetches the attempt by reference and **re-reads the payment from Konnect** (`konnectService.getPaymentDetails`) before acting                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Server-to-server verification        | Yes; acts only on `status === 'completed'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Order / amount / currency            | Attempt found by its own reference; captured amount must equal `toMillimes(attempt.amount)` (`konnect-order.service.ts:179-180`) or the payment is reconciled as anomalous with a refund case. **Currency and receiving wallet are not compared.** The payment is initiated with `token: 'TND'` and our `receiverWalletId` (`konnect.service.ts:106-109`); Konnect documents both `token` and `receiverWallet` in the get-payment response **[docs]**, but `KonnectPaymentDetails` (`konnect.service.ts:31-43`) does not declare them, so nothing reads them. **Separate payment-integrity risk R-PAY-1 (§6.4), not a CSRF control** |
| Duplicates                           | Idempotent: attempt claim `pending -> processing`, conditional order transition on `PENDING_PAYMENT`, and per-payment reconciliation (commits `cf09fd32`, `7784777e`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Payer's browser                      | Not redirected to it (`silentWebhook: true`). Anyone can still request the URL directly; that is safe only because the handler acts on Konnect's server-to-server answer, never on the request                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Decision                             | **W1: no CSRF token, no exemption decorator.** It relies on no cookie credential, so the global rule (§4.1) never asks it for one. A browser that reaches it with cookies gains nothing: the handler ignores identity. CSRF not applying does **not** make the callback safe by itself; its safety rests on the verification rows above, and R-PAY-1 is the gap in them                                                                                                                                                                                                                                                              |

The same holds for `POST /payments/webhook/konnect` (kept for a provider POST
that the docs do not describe, Q4) and `POST /subscriptions/webhook/konnect`
(`src/subscription/subscription.controller.ts:54-61`; verified via
`getPaymentDetails` and an amount check in `subscription.service.ts:134-190`).

### 3.2 Full inventory

<!-- generated from test/security/route-inventory.ts collectRoutes(): 236 routes -->

| Route                                                                    | Controller                                                 | Auth mode (actual)                                                             | Current CSRF                  | Proposed | Reason / compatibility                                                                                                                                       | Tests                   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| `DELETE /admin/announcements/:id`                                        | `admin/controllers/announcement.controller.ts`             | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /admin/geozones/:id`                                             | `admin/controllers/geozone.controller.ts`                  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /admin/team/:id`                                                 | `admin/controllers/team-management.controller.ts`          | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /admin/users/:userId`                                            | `admin/controllers/user-management.controller.ts`          | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /analytics/dashboards/:id`                                       | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /analytics/dashboards/:id/widgets/:widgetId`                     | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /auth/me`                                                        | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /establishments/:id`                                             | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /establishments/:id/documents/:documentType`                     | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /favorites/:id`                                                  | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /favorites/item/:type/:itemId`                                   | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /favorites/lists/:id/items/:itemId/:type`                        | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /notifications/device-token`                                     | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /offers/:id`                                                     | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /orders/:id`                                                     | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /organizations/:id/establishments/:establishmentId`              | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /organizations/invitations/:invitationId`                        | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /privacy/data/delete`                                            | `users/controllers/privacy.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /reviews/:id`                                                    | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (CONSUMER, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /user-locations/history`                                         | `geolocation/controllers/user-location.controller.ts`      | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /user-locations/saved/:locationId`                               | `geolocation/controllers/user-location.controller.ts`      | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /users/:id`                                                      | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `DELETE /voting/admin/cycles/:id`                                        | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `GET /auth/verify-email`                                                 | `auth/auth-redirect.controller.ts`                         | emailed token in URL; sets session cookies on a GET today                      | none (GET)                    | **G1**   | Becomes side-effect free: no verification, no cookies; 302 to the web confirmation page (§4.8). No in-repo caller links here (the email uses the web page)   | T-G1, T-G2              |
| `GET /payments/webhook/konnect`                                          | `payments/payments.controller.ts`                          | webhook (no cookies relied on); payment_ref untrusted                          | none (GET)                    | **W1**   | Provider contract is GET. Verified server-to-server; idempotent (§3.1)                                                                                       | T-W1..W4                |
| `PATCH /admin/announcements/:id`                                         | `admin/controllers/announcement.controller.ts`             | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/donations/pool`                                            | `donations/donations-admin.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/driver-cash/orders/:orderId/recovery`                      | `drivers/driver-cash-admin.controller.ts`                  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/establishments/:establishmentId/status`                    | `admin/controllers/establishment-management.controller.ts` | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/establishments/:establishmentId/subscription/mark-as-paid` | `admin/controllers/establishment-management.controller.ts` | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/establishments/:establishmentId/trial`                     | `admin/controllers/establishment-management.controller.ts` | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/geozones/:id`                                              | `admin/controllers/geozone.controller.ts`                  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/support-tickets/:id/assign`                                | `admin/controllers/support-ticket.controller.ts`           | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/support-tickets/:id/priority`                              | `admin/controllers/support-ticket.controller.ts`           | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/support-tickets/:id/status`                                | `admin/controllers/support-ticket.controller.ts`           | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/team/:id/permissions`                                      | `admin/controllers/team-management.controller.ts`          | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/team/:id/role`                                             | `admin/controllers/team-management.controller.ts`          | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /admin/users/:userId/status`                                      | `admin/controllers/user-management.controller.ts`          | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /drivers/status`                                                  | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /establishments/:id`                                              | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /establishments/:id/documents/:documentType/verify`               | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /establishments/:id/reject`                                       | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /establishments/:id/status`                                       | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /establishments/:id/verify`                                       | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /inventory/:id/stock`                                             | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /leaderboard/preference`                                          | `leaderboard/leaderboard.controller.ts`                    | cookie (web) or Bearer (mobile) (MERCHANT, LOCATION_MANAGER)                   | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /loyalty/leaderboard-consent`                                     | `loyalty/loyalty.controller.ts`                            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /moderation/actions/:id`                                          | `moderation/controllers/moderation-action.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /moderation/actions/:id/revoke`                                   | `moderation/controllers/moderation-action.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /moderation/reports/:id`                                          | `moderation/controllers/report.controller.ts`              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /notifications/:id/read`                                          | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /notifications/preferences`                                       | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /notifications/read/all`                                          | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id`                                                      | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/cancel-reservation`                                   | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/confirm-sale`                                         | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/disable`                                              | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN, LOCATION_MANAGER)            | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/enable`                                               | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN, LOCATION_MANAGER)            | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/feature`                                              | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/images`                                               | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/reactivate`                                           | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN, LOCATION_MANAGER)            | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/reserve`                                              | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/status`                                               | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN, MERCHANT, LOCATION_MANAGER)            | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /offers/:id/unfeature`                                            | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /orders/:id/approve-pickup-extension`                             | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (MERCHANT, LOCATION_MANAGER)                   | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /orders/:id/cancel`                                               | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /orders/:id/confirm-pickup`                                       | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /orders/:id/status`                                               | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /orders/:id/unlock-pickup`                                        | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN, LOCATION_MANAGER)            | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /orders/approve-expiration`                                       | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (MERCHANT, LOCATION_MANAGER)                   | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /organizations/:id`                                               | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /organizations/:id/status`                                        | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /privacy/settings`                                                | `users/controllers/privacy.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /reviews/:id`                                                     | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (CONSUMER, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /reviews/:id/moderate`                                            | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /sustainability/monthly-goal`                                     | `sustainability/controllers/sustainability.controller.ts`  | cookie (web) or Bearer (mobile) (MERCHANT, LOCATION_MANAGER)                   | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/:id`                                                       | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/:id/restore`                                               | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/:id/status`                                                | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/location`                                                  | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/me/location-preferences`                                   | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/me/password`                                               | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/profile`                                                   | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /users/profile/image`                                             | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /voting/admin/cycles/:id`                                         | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PATCH /voting/admin/prize-claims/:id`                                   | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/announcements`                                              | `admin/controllers/announcement.controller.ts`             | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/announcements/:id/archive`                                  | `admin/controllers/announcement.controller.ts`             | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/announcements/:id/publish`                                  | `admin/controllers/announcement.controller.ts`             | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/community-goal/reset`                                       | `community-goal/community-goal-admin.controller.ts`        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/community-goal/target`                                      | `community-goal/community-goal-admin.controller.ts`        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/config/import`                                              | `admin/controllers/system-config.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/config/rollback/:version`                                   | `admin/controllers/system-config.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/config/validate-import`                                     | `admin/controllers/system-config.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/donations/pool/reset`                                       | `donations/donations-admin.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/donations/pool/start-season`                                | `donations/donations-admin.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/driver-cash/drivers/:driverId/float`                        | `drivers/driver-cash-admin.controller.ts`                  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/driver-cash/drivers/:driverId/handovers`                    | `drivers/driver-cash-admin.controller.ts`                  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/drivers`                                                    | `admin/controllers/admin-drivers.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/establishments/:establishmentId/approve`                    | `admin/controllers/establishment-management.controller.ts` | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/establishments/:establishmentId/verify-documents`           | `admin/controllers/establishment-management.controller.ts` | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/geozones`                                                   | `admin/controllers/geozone.controller.ts`                  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/notifications/broadcast`                                    | `admin/controllers/notification-management.controller.ts`  | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/offers/:id/restore`                                         | `admin/controllers/offer-management.controller.ts`         | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/offers/bulk-action`                                         | `admin/controllers/offer-management.controller.ts`         | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/orders/:id/cancel`                                          | `admin/controllers/order-management.controller.ts`         | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/orders/:id/refund`                                          | `admin/controllers/order-management.controller.ts`         | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/support-tickets/:id/reply`                                  | `admin/controllers/support-ticket.controller.ts`           | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/team/invite`                                                | `admin/controllers/team-management.controller.ts`          | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /admin/users/bulk-action`                                          | `admin/controllers/user-management.controller.ts`          | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/business-metrics`                                       | `analytics/controllers/analytics.controller.ts`            | cookie (web) or Bearer (mobile) (MERCHANT, LOCATION_MANAGER)                   | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/cache/invalidate`                                       | `analytics/controllers/analytics.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/dashboards`                                             | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/dashboards/:id/clone`                                   | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/dashboards/:id/widgets`                                 | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/dashboards/templates/:templateId/apply`                 | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/user-analytics`                                         | `analytics/controllers/analytics.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /analytics/validate-filters`                                       | `analytics/controllers/analytics.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/admin/clear-ip-blocks`                                       | `auth/admin-auth.controller.ts`                            | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/admin/unlock-account/:userId`                                | `auth/admin-auth.controller.ts`                            | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/check-password-strength`                                     | `auth/auth.controller.ts`                                  | none                                                                           | none                          | **N1**   | Stateless computation                                                                                                                                        | T-N1                    |
| `POST /auth/force-password-change`                                       | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/forgot-password`                                             | `auth/auth.controller.ts`                                  | none                                                                           | none                          | **N1**   | No session read or issued; byte-identical response (enumeration rule). Throttled                                                                             | T-N1                    |
| `POST /auth/generate-password`                                           | `auth/auth.controller.ts`                                  | none                                                                           | none                          | **N1**   | Stateless computation                                                                                                                                        | T-N1                    |
| `POST /auth/google`                                                      | `auth/auth.controller.ts`                                  | provider assertion; response sets session cookies                              | none                          | **L1**   | Same as login                                                                                                                                                | T-L1, T-L3, T-M1        |
| `POST /auth/login`                                                       | `auth/auth.controller.ts`                                  | none (credentials in body); response sets session cookies                      | none                          | **L1**   | Login CSRF. Released mobile sends no cookies and no Origin; it keeps body tokens                                                                             | T-L1..L5, T-M1          |
| `POST /auth/logout`                                                      | `auth/auth.controller.ts`                                  | cookies, optional Bearer                                                       | none                          | **P1**   | Logout CSRF ends a victim session; protect like any cookie-authenticated write                                                                               | T-O1, T-O2, T-M3        |
| `POST /auth/logout-all`                                                  | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/mfa/backup-codes/regenerate`                                 | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/mfa/disable`                                                 | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/mfa/emergency-tokens`                                        | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/mfa/setup`                                                   | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/mfa/verify`                                                  | `auth/auth.controller.ts`                                  | MFA token in body; response sets session cookies                               | none                          | **L1**   | Completes a login: same as login                                                                                                                             | T-L1, T-L3              |
| `POST /auth/mfa/verify-setup`                                            | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/refresh`                                                     | `auth/auth.controller.ts`                                  | refresh token: body (mobile) or cookie (web)                                   | none                          | **R1**   | Body mode is not CSRF-able (attacker lacks the token); cookie mode needs origin + a token bound to the refresh `familyId` or a pre-session token (§4.4)      | T-R1..R5, T-M2          |
| `POST /auth/register`                                                    | `auth/auth.controller.ts`                                  | none; issues **no** session (no cookies, no tokens; `auth.service.ts:228-233`) | none                          | **N1**   | Corrected by review: creates a PENDING account and asks the user to verify first; nothing to plant                                                           | T-N1                    |
| `POST /auth/resend-verification`                                         | `auth/auth.controller.ts`                                  | none                                                                           | none                          | **N1**   | No session; throttled                                                                                                                                        | T-N1                    |
| `POST /auth/reset-password`                                              | `auth/auth.controller.ts`                                  | emailed token in body                                                          | none                          | **N1**   | Authenticated by the emailed secret; issues no cookies or tokens (verified: `resetPassword` never calls `generateTokenPair`; controller `:401` sets none)    | T-N1                    |
| `POST /auth/terminate-session/:sessionId`                                | `auth/auth.controller.ts`                                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /auth/verify-email`                                                | `auth/auth.controller.ts`                                  | emailed token in body; sets session cookies today                              | none                          | **L1**   | Browser: origin check + pre-session token after a user click; **verifies but issues no session** (§4.8). Signal-free (released mobile): body tokens as today | T-G2..G5, T-M1          |
| `POST /csp-report`                                                       | `common/controllers/csp-report.controller.ts`              | none (browser report)                                                          | none                          | **X1**   | Browser-originated by design, carries no session, writes only a log line                                                                                     | T-X1                    |
| `POST /drivers/location`                                                 | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /drivers/orders/:id/accept`                                        | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /drivers/orders/:id/deliver`                                       | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /drivers/orders/:id/fail`                                          | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /drivers/orders/:id/pickup`                                        | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /drivers/orders/:id/unassign`                                      | `drivers/drivers.controller.ts`                            | cookie (web) or Bearer (mobile) (DRIVER)                                       | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /enterprise/inquiry`                                               | `enterprise/enterprise.controller.ts`                      | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /establishments`                                                   | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /establishments/:id/documents`                                     | `establishments/establishments.controller.ts`              | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /favorites`                                                        | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /favorites/bulk/add`                                               | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /favorites/lists`                                                  | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /favorites/lists/:id/items`                                        | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /favorites/lists/:id/share`                                        | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /favorites/toggle`                                                 | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /geolocation/center/calculate`                                     | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /geolocation/distance/calculate`                                   | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /geolocation/distances/calculate`                                  | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /geolocation/geocode`                                              | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /geolocation/geofence/check`                                       | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /geolocation/reverse-geocode`                                      | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /geolocation/validate/coordinates`                                 | `geolocation/controllers/geolocation.controller.ts`        | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /inventory`                                                        | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /inventory/:id/confirm-sale`                                       | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /inventory/:id/release`                                            | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /inventory/:id/reserve`                                            | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (CONSUMER, MERCHANT, ADMIN)                    | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /inventory/alerts/:alertId/acknowledge`                            | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /inventory/bulk-update`                                            | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /loyalty/account`                                                  | `loyalty/loyalty.controller.ts`                            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /loyalty/donate`                                                   | `loyalty/loyalty.controller.ts`                            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /loyalty/login-streak`                                             | `loyalty/loyalty.controller.ts`                            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /loyalty/points/add/:userId`                                       | `loyalty/loyalty.controller.ts`                            | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /loyalty/prize-claim/discount`                                     | `loyalty/loyalty.controller.ts`                            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /moderation/actions`                                               | `moderation/controllers/moderation-action.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /moderation/actions/bulk`                                          | `moderation/controllers/moderation-action.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /moderation/reports`                                               | `moderation/controllers/report.controller.ts`              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /moderation/reports/:id/assign`                                    | `moderation/controllers/report.controller.ts`              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /notifications/device-token`                                       | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /notifications/send`                                               | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /notifications/send/bulk`                                          | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /notifications/trigger/:trigger`                                   | `notifications/controllers/notifications.controller.ts`    | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /offers`                                                           | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (MERCHANT, LOCATION_MANAGER)                   | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /offers/admin/trigger-auto-featuring`                              | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /orders`                                                           | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (CONSUMER)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /orders/:id/extend-pickup`                                         | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (CONSUMER, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /orders/:id/retry-payment`                                         | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (CONSUMER)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /orders/update-expired`                                            | `orders/order.controller.ts`                               | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /organizations`                                                    | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /organizations/:id/establishments/:establishmentId`                | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /organizations/:id/invitations`                                    | `organizations/organizations.controller.ts`                | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /organizations/invitations/accept`                                 | `organizations/organizations.controller.ts`                | optional auth (public + JwtAuthGuard)                                          | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /payments/webhook/konnect`                                         | `payments/payments.controller.ts`                          | webhook (no cookies relied on)                                                 | none                          | **W1**   | Same handler semantics as the GET; Konnect documents GET only (open question Q4)                                                                             | T-W1..W4                |
| `POST /privacy/consent/international`                                    | `users/controllers/privacy.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /privacy/consent/tunisia`                                          | `users/controllers/privacy.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /privacy/consent/withdraw`                                         | `users/controllers/privacy.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /privacy/data/export`                                              | `users/controllers/privacy.controller.ts`                  | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /proximity-search/all`                                             | `geolocation/controllers/proximity-search.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /proximity-search/delivery-radius`                                 | `geolocation/controllers/proximity-search.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /proximity-search/establishments`                                  | `geolocation/controllers/proximity-search.controller.ts`   | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /proximity-search/map-establishments`                              | `geolocation/controllers/proximity-search.controller.ts`   | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /proximity-search/offers`                                          | `geolocation/controllers/proximity-search.controller.ts`   | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /public/waitlist`                                                  | `public/public.controller.ts`                              | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /reviews`                                                          | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (CONSUMER)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /reviews/:id/interact`                                             | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (CONSUMER, MERCHANT)                           | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /reviews/:id/report`                                               | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (CONSUMER, MERCHANT)                           | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /reviews/:id/response`                                             | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /reviews/:id/share`                                                | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (CONSUMER, MERCHANT)                           | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /reviews/bulk/moderate`                                            | `reviews/reviews.controller.ts`                            | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /search`                                                           | `search/search.controller.ts`                              | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /subscriptions/initiate`                                           | `subscription/subscription.controller.ts`                  | cookie (web) or Bearer (mobile) (MERCHANT)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /subscriptions/webhook/konnect`                                    | `subscription/subscription.controller.ts`                  | webhook (no guard; no cookies relied on)                                       | none                          | **W1**   | Verified server-to-server via getPaymentDetails; amount checked                                                                                              | T-W5                    |
| `POST /user-locations/history`                                           | `geolocation/controllers/user-location.controller.ts`      | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /user-locations/saved`                                             | `geolocation/controllers/user-location.controller.ts`      | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /users`                                                            | `users/user.controller.ts`                                 | optional auth (public + JwtAuthGuard)                                          | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `POST /users/phone/resend-code`                                          | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /users/phone/verify`                                               | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /users/phone/verify-request`                                       | `users/user.controller.ts`                                 | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/admin/cycles`                                              | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/admin/cycles/:id/activate`                                 | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/admin/cycles/:id/archive`                                  | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/admin/cycles/:id/retry-snapshot`                           | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/admin/cycles/:id/tally`                                    | `voting/voting-admin.controller.ts`                        | cookie (web) or Bearer (mobile) (ADMIN, MODERATOR)                             | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/claim-prize`                                               | `voting/voting.controller.ts`                              | cookie (web) or Bearer (mobile) (CONSUMER)                                     | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /voting/vote`                                                      | `voting/voting.controller.ts`                              | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `POST /waitlist/subscribe`                                               | `waitlist/waitlist.controller.ts`                          | none (public)                                                                  | none                          | **N1**   | Reads and issues no session; anonymous write                                                                                                                 | T-N1                    |
| `PUT /admin/config`                                                      | `admin/controllers/system-config.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /analytics/dashboards/:id`                                          | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /analytics/dashboards/:id/default`                                  | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /analytics/dashboards/:id/widgets/:widgetId`                        | `analytics/controllers/dashboard.controller.ts`            | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /favorites/:id`                                                     | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /favorites/lists/:id`                                               | `favorites/favorites.controller.ts`                        | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /inventory/:id`                                                     | `inventory/inventory.controller.ts`                        | cookie (web) or Bearer (mobile) (MERCHANT, ADMIN)                              | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /offers/update-expired`                                             | `offers/offers.controller.ts`                              | cookie (web) or Bearer (mobile) (ADMIN)                                        | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /user-locations/preferences`                                        | `geolocation/controllers/user-location.controller.ts`      | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |
| `PUT /user-locations/saved/:locationId`                                  | `geolocation/controllers/user-location.controller.ts`      | cookie (web) or Bearer (mobile)                                                | none (CsrfGuard unregistered) | **P1**   | Cookie-authenticated browser write                                                                                                                           | T-P1..P8 (matrix), T-M4 |

---

## 4. Proposed design

### 4.1 Authentication mode and when CSRF applies

**Rule A - credential precedence.** One shared, server-side resolver decides
which credential a request uses. It replaces the `fromExtractors([...])` chain
in `JwtStrategy` (`jwt.strategie.ts:31-42`) and is called by the CSRF guard and
by every handler that reads an auth cookie itself (`refresh`, `logout`). No
client-supplied flag (`X-Platform`, `X-App-Version`) or `User-Agent` takes part.

Definitions:

- **Authorization present**: `req.headers.authorization` is defined, whatever
  its value (including empty).
- **Well-formed Bearer**: the entire header value matches
  `^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$` -
  scheme case-insensitive (RFC 7235 §2.1), exactly one space, one compact JWS.
  This is stricter than passport-jwt's `/(\S+)\s+(\S+)/`, which accepts
  `Bearer a b c` (§1.3).

| #   | Request                                                                                             | Route behind `JwtAuthGuard` (not `@Public`)         | `@Public` route (guard may run, failure swallowed)     | CSRF                                                   |
| --- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| 1   | Well-formed Bearer that verifies (HS256, `JWT_SECRET`, `exp`) and user `ACTIVE`                     | authenticated, mode `bearer`; cookies never read    | same                                                   | none: no cookie credential is read                     |
| 2   | Well-formed Bearer that does not verify                                                             | **401**                                             | anonymous; cookies never read                          | none                                                   |
| 3   | Authorization present but not a well-formed Bearer (`Bearer`, `Bearer `, `Basic x`, `Bearer a b c`) | **401** (change: today it falls back to the cookie) | anonymous; cookies never read (change: today fallback) | none                                                   |
| 4   | No Authorization, access cookie that verifies                                                       | mode `cookie`                                       | mode `cookie` (`req.user` set)                         | **required** on unsafe methods (P1, and Rule B routes) |
| 5   | No Authorization, access cookie absent or not verifiable                                            | 401 (from `JwtAuthGuard`, after the CSRF guard)     | anonymous                                              | per route policy (L1, R1, N1, W1, X1)                  |
| 6   | Valid cookies **and** an Authorization header                                                       | rows 1-3 decide; cookies are never consulted        | same                                                   | as rows 1-3                                            |

**Invariant:** _when an Authorization header is present, no cookie credential
(access, refresh or session cookie) is read for that request, by any code._ A
request is therefore excused from CSRF only because no cookie can authenticate
it, never "merely because it contains an Authorization header": the resolver
makes the header and the cookies mutually exclusive, and T-P5 proves it on both
a protected and a `@Public` route. A cross-site page cannot attach an
Authorization header without a CORS preflight that only allowlisted origins
pass.

Rows 2 and 3 return 401 on protected routes because passport receives no token
from the resolver and fails; on `@Public` routes `JwtAuthGuard`
(`jwt-auth.guard.ts:25-42`) already swallows that failure, so the request is
anonymous and the cookies stay unread. Released mobile builds send
`Authorization` only when a Keychain token exists
(`apps/mobile/src/services/apiClient.ts:235-236`), so row 3 is not a path they
take.

**Rule B - routes that read cookies themselves.** `POST /auth/refresh` reads
`body.refreshToken ?? cookie` (`auth.controller.ts:487-495`) and
`POST /auth/logout` reads the session and refresh cookies (`:559-566`). Both
read cookies only through the resolver, so the invariant holds for them too:
refresh with an Authorization header and no body token is 401, and its cookie is
not read. Any future `@Public` route whose handler uses `req.user` must declare
`@CsrfPolicy('P1')`; T-P8 fails a `@Public` unsafe route with no declared
policy. The two current optional-auth writes (`POST /users`,
`POST /organizations/invitations/accept`) were re-read and use only the body
(`user.controller.ts:142-170`, `organizations.controller.ts:64-69`), so they
stay N1.

**Rule C - enforcement point and pipeline order.** One `CsrfGuard` registered as
`APP_GUARD`. NestJS runs global guards **before** controller and route guards,
and all guards before interceptors, pipes and the handler (NestJS request
lifecycle). Two consequences:

- A rejection happens before any business side effect. The request-path
  middleware (`src/app.module.ts:193` correlation id and sanitization;
  `src/main.ts:229` Helmet, `:305` compression, `:310` root responder, `:351`
  cookie-parser, `:361,365` static files) performs no business writes.
- `req.user` is **not yet set** when `CsrfGuard` runs, because `JwtAuthGuard` is
  a route guard. The guard therefore verifies the access cookie itself with the
  same resolver and `JwtService` (HS256, `JWT_SECRET`, `exp`) to read `fid`. An
  access cookie that does not verify is treated as no credential (row 5): the
  guard lets the request reach `JwtAuthGuard`, which returns 401 on a protected
  route, and the web client's existing 401 refresh path takes over. This is safe
  because an unverifiable cookie authenticates nothing.

**Rule D - every unsafe route resolves to a policy.** A route-policy decorator
(`@CsrfPolicy('L1' | 'R1' | 'N1' | 'W1' | 'X1' | 'P1')`). Without one, a route
behind `JwtAuthGuard` defaults to P1 (fail closed); a `@Public` or unguarded
unsafe route without one fails T-P8, which walks `collectRoutes()` exactly as
`authorization.spec.ts` does for authentication. A route that forgets a
decorator fails CI rather than shipping open.

### 4.2 Pre-session tokens, login and rotation (L1)

OWASP: login forms need pre-session tokens, and the session must be renewed at
login.

1. **`GET /auth/csrf-token`** (safe, no business state) resolves the binding,
   first match wins, never from request input:
   1. an access cookie that verifies and carries `fid` -> kind `s`, sid = `fid`;
   2. else a refresh cookie whose JWT verifies (`JWT_REFRESH_SECRET`, `exp`) ->
      kind `s`, sid = its `familyId`. In production the refresh cookie has
      `Path=/` and is present; in development it is scoped to
      `/api/v1/auth/refresh` (§1.4) and is not, which is why step 3 exists;
   3. else the pre-session cookie (reused while valid, otherwise created from 32
      CSPRNG bytes) -> kind `p`, sid = the pre-session id.

   Response `{ token, expiresAt }` with `Cache-Control: no-store` and
   `Vary: Cookie`. It sets no CSRF cookie. A request with
   `Sec-Fetch-Site: cross-site`, or with an `Origin` outside
   `CSRF_TRUSTED_ORIGINS`, gets 403 `CSRF_ORIGIN_REJECTED` and no token, so a
   broad `CORS_ORIGINS` entry (§1.7) cannot be used to read one.

2. **Pre-session cookie**: `__Host-tftw-presession` in production,
   `tftw-presession` in development (matching the existing unprefixed
   development names, `cookie-security.util.ts:32-39`); `HttpOnly`, `Secure` in
   production, `SameSite=Strict`, `Path=/`, host-only, `Max-Age` 2 h. It
   authenticates nothing; it only anchors a token to one browser.
3. **A browser request to an L1 route** (it carries `Origin` or any
   `Sec-Fetch-*` header, or any cookie) must pass the origin check (§4.3) and
   present a kind `p` token bound to its pre-session cookie, or a kind `s` token
   bound to its current session.
4. **On success** the response sets the session cookies, **deletes the
   pre-session cookie**, and returns a new kind `s` token for the new `familyId`
   in the body (`csrfToken`). Tokens of the previous family stop matching this
   browser's new access cookie at once.
5. **A request with no browser signal and no cookie** (released mobile, server
   scripts) proceeds without a token and receives **body tokens only, no
   `Set-Cookie`** (in `enforce`; §4.7). Planting a session in a browser needs
   the browser to receive `Set-Cookie`, and a browser that sends neither
   `Origin` nor `Sec-Fetch-*` on this request therefore leaves with no session:
   login CSRF cannot use this branch whatever the browser. Mobile ignores
   cookies already (§2.3) and loses nothing.

L1 routes after the review: `POST /auth/login`, `POST /auth/google`,
`POST /auth/mfa/verify`, and the signal-free path of `POST /auth/verify-email`.
`POST /auth/register` issues no session and is N1 (§1.5). The browser path of
`POST /auth/verify-email` issues no session either (§4.8).

`POST /auth/refresh` in cookie mode accepts a kind `s` token bound to the
refresh cookie's `familyId`, or a kind `p` token bound to the pre-session
cookie. The second is what lets a fresh tab whose access token has expired
refresh in development, where the refresh cookie is path-scoped. Either proves
that same-origin script read a token; neither is mintable cross-site.

### 4.3 Browser-origin check

Applied to unsafe methods whenever a cookie credential is relied on (P1, R1
cookie mode, logout, Rule B), to the browser path of L1, and to N1 requests that
carry cookies. Never applied to rows 1-3 of §4.1 (no cookie is read) or to
webhooks without a cookie credential.

Inputs are the request headers `Sec-Fetch-Site`, `Origin` and `Referer` only.
The expected values come from static configuration (`CSRF_TRUSTED_ORIGINS`).
`Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `req.hostname` and
`req.protocol` (all influenced by `trust proxy`, `main.ts:181`) are **never**
used to build or compare the expected origin, so a spoofed forwarded header
cannot widen it.

| Step | Condition                                                                                                                   | Result                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1    | Any of the three headers present more than once, longer than 2048 bytes, or not visible ASCII                               | reject (malformed)                                  |
| 2    | `Sec-Fetch-Site: cross-site`                                                                                                | **reject**                                          |
| 3    | `Sec-Fetch-Site` has a value other than `cross-site`, `same-site`, `same-origin`, `none`                                    | reject (malformed)                                  |
| 4    | `Sec-Fetch-Site: same-site`, `same-origin`, `none`, or absent                                                               | continue: `Sec-Fetch-Site` alone never admits       |
| 5    | `Origin: null`                                                                                                              | **reject**                                          |
| 6    | `Origin` present and not a serialized origin (`scheme://host[:port]`, no path, query, fragment, userinfo or trailing slash) | reject (malformed)                                  |
| 7    | `Origin` present: byte-for-byte equal to an entry of `CSRF_TRUSTED_ORIGINS`                                                 | pass to the token check (§4.4)                      |
| 8    | `Origin` present, any other value (including a sibling subdomain, `same-site` or not)                                       | **reject**                                          |
| 9    | `Origin` absent, `Referer` present: WHATWG `new URL(referer).origin` equals an entry                                        | pass to the token check                             |
| 10   | `Origin` absent, `Referer` present but unparseable or with any other origin                                                 | reject                                              |
| 11   | `Origin` and `Referer` both absent                                                                                          | **reject** (OWASP: absent headers are not evidence) |

All rejections are 403 `CSRF_ORIGIN_REJECTED` (new code, en/fr/ar), never
retried by the client. `same-site` is therefore never trusted on its own: in
direct mode the web origin arrives as `same-site` and is admitted only by its
exact `Origin` (step 7), and a sibling such as
`https://blog.toofreshtowaste.com` is `same-site` too and is rejected at step 8.

**Allowlist:** `CSRF_TRUSTED_ORIGINS`, exact serialized origins only, no
`regex:`, no wildcard, required in production. It is deliberately not derived
from `CORS_ORIGINS`, which accepts `regex:` (`main.ts:401`). Every entry must
also be a CORS origin, or the browser cannot send the header. The production
values are a deployment prerequisite (Q2), not a design gap. SameSite=Lax
cookies and the CORS allowlist stay as defence in depth.

### 4.4 Token design

**Format** (103 ASCII characters):

```
token = "v1" "." kind "." iat "." rand "." mac
kind  = "s" (bound to a session family) | "p" (bound to a pre-session)
iat   = 10 decimal digits, Unix seconds
rand  = base64url, no padding, of 32 CSPRNG bytes  (43 chars)
mac   = base64url, no padding, of HMAC-SHA256(CSRF_SECRET, msg)  (43 chars)
msg   = "tftw-csrf" field, then "v1", kind, sid, iat, rand,
        each encoded as <UTF-8 byte length> ":" <value>, concatenated
```

`iat` and `kind` travel in the token because the server must recompute the MAC
from them; the previous draft put `iat` only inside the MAC, which could not be
verified. Length-prefixing every field removes boundary ambiguity, as
`csrf-csrf`'s `constructMessage` does.

**`sid` comes only from server-verified state, never from the request:**

| Context                           | `sid`                                                                                                                                                           | Format check          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| P1, logout, Rule B (kind `s`)     | `fid` claim of the access cookie JWT verified by the guard. Added to `accessPayload` (`token.service.ts:142`) from the same `familyId`                          | UUID, 36 chars        |
| R1 cookie mode (kind `s`)         | `familyId` claim of the refresh cookie JWT verified with `JWT_REFRESH_SECRET`; the handler still runs the full database validation (`token.service.ts:218-431`) | UUID, 36 chars        |
| L1, R1, token endpoint (kind `p`) | value of the pre-session cookie                                                                                                                                 | `^[A-Za-z0-9_-]{43}$` |

**Validation sequence**, stopping at the first failure with 403 `CSRF_INVALID`;
nothing reaches a handler:

1. Exactly one `X-CSRF-Token` header, a string of at most 128 bytes. (Duplicate
   custom headers reach Express joined by `, `, which step 2 rejects.) No other
   source: no body field, no query parameter, no cookie.
2. Match `^v1\.([sp])\.([0-9]{10})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$`.
   Any malformed encoding, wrong version, padding, `+` or `/` fails here, before
   any decoding.
3. `kind` is accepted by the route: P1 and logout `s`; R1 cookie mode and L1 `s`
   or `p`.
4. `now - iat` lies within `[-60 s, 24 h]`.
5. Resolve `sid` for that kind from the table above. Missing, unverifiable, or
   failing its format check -> reject. An access token issued before deploy has
   no `fid` and is rejected here (§6.4).
6. Recompute the MAC with `CSRF_SECRET`; base64url-decode both MACs; if either
   decoded length is not 32 bytes, reject (this is checked before the comparison
   because `crypto.timingSafeEqual` throws on unequal lengths); compare with
   `crypto.timingSafeEqual`. If that fails and `CSRF_SECRET_PREVIOUS` is set,
   repeat with it.
7. Pass.

Tokens are stateless: no server store, reusable within their session for 24 h,
which OWASP permits for per-session tokens.

**Is `familyId` a sound binding? Yes, with stated limits** (lifecycle evidence
in §1.5):

- Server-generated with `uuidv4()` (122 random bits), new per login, unique per
  session family, and stable across refresh rotation because refresh takes it
  from the database record. An attacker cannot choose or influence the victim's
  value; they can only obtain tokens for their own families, which never match
  the victim's access cookie.
- It is not secret (it is readable in a refresh JWT payload). It does not need
  to be: the HMAC key is the secret.
- **Limit:** access JWTs are not revocable today (`JwtStrategy.validate` ignores
  `ver`, `jwt.strategie.ts:49-54`). After logout in another browser, or a family
  revocation, an access cookie of that family keeps working for up to 15 min,
  and so does a token bound to it. That is the existing access-token revocation
  gap (R-AUTH-2, §6.4), not a CSRF bypass: forging still requires reading the
  token, which only same-origin script can do. The previous draft's claim that
  "an old token authorises nothing" after logout was wrong and is withdrawn. If
  stricter coupling is wanted, the minimum change is to make `JwtStrategy`
  honour `ver` and family revocation (one lookup per request), a separate
  authentication decision, not part of CSRF.
- Rejected alternatives: the session cookie (unreadable, §1.4), the user id or
  email (not session-dependent, OWASP), the access token `jti` (changes on every
  refresh, so every refresh would invalidate the token).

| Property        | Design                                                                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport       | Header `X-CSRF-Token` only. Never in a URL, a body field, or a log line                                                                                                                                                          |
| Separate cookie | **None** for sessions; only the pre-session cookie before login                                                                                                                                                                  |
| Lifetime        | 24 h by `iat`; refresh does not change `fid`, so refresh does not invalidate the token                                                                                                                                           |
| Rotation        | A new token in the body of every session-issuing response (L1, refresh). The client clears its token on logout and on `auth:logout` cross-tab sync                                                                               |
| Secret          | `CSRF_SECRET` required in every environment (Joi), at least 32 bytes, must differ from `JWT_SECRET`, `JWT_REFRESH_SECRET` and `COOKIE_SECRET`, **no fallback**. `CSRF_SECRET_PREVIOUS` optional, verification only, for rotation |

### 4.5 Web client and the Next.js silent refresh

- **One attach point.** A request interceptor on `apiClient` adds `X-CSRF-Token`
  only when the **fully resolved** request URL
  (`new URL(config.url, config.baseURL)`) has exactly the configured API origin,
  so an absolute external URL never receives it. Bypass 1 (`api-client.ts:143`)
  moves onto the same instance. `EnterpriseForm` (public N1 route) sends
  `credentials: 'omit'`.
- **Cache.** One in-memory token per tab, fetched lazily; replaced from the
  `csrfToken` field of every session-issuing response; cleared on logout and on
  `auth:logout` cross-tab sync. Never stored in `localStorage`, cookies or a
  URL.
- **Retry.** On `403` with code **`CSRF_INVALID`** only: drop the cached token,
  fetch a new one, retry the request **once**. Safe because the guard rejects
  before any handler or side effect (Rule C), which T-P2 and T-P6 prove.
  `CSRF_ORIGIN_REJECTED` and every other failure of a non-idempotent request are
  never retried.
- **CORS.** Add `X-CSRF-Token` to `allowedHeaders` (`main.ts:421`) in the first
  backend deploy, before the web sends it (direct mode would fail preflight).

**Silent refresh (decision C).** Today the middleware redirects to
`GET /api/auth/silent-refresh`, which forwards the browser's whole `Cookie`
header to `POST /auth/refresh` server-to-server with no `Origin` and no token
(§2.2).

| Option                                                                                     | Assessment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Keep the server route; it fetches a token with the forwarded cookies and sets `Origin` | **Rejected.** The route becomes a confused deputy: any top-level navigation to it, from any site, gets a token minted and a trusted `Origin` written by our own server, so the backend's checks see a legitimate request. Its only possible guard, rejecting `Sec-Fetch-Site: cross-site`, also rejects real users: someone arriving from an external link carries `cross-site` through the middleware redirect, because Fetch Metadata keeps the most cross-site value across a redirect chain (W3C Fetch Metadata, §7). It also needs the backend to trust an `Origin` that a server wrote                                                               |
| (b) **Client-side session restore**                                                        | **Recommended.** The middleware redirects to `/[locale]/session/restore?redirect=<path>` instead (a client page, `noindex`, `Cache-Control: no-store`). In the browser it calls `GET /auth/csrf-token` and then `POST /auth/refresh` through `apiClient`, so the backend sees the browser's real `Origin` and `Sec-Fetch-Site` and applies §4.3 and §4.4 unchanged. Success: `router.replace(redirect)` with today's open-redirect check (`^/(?!/)`). 401: login with `callbackUrl`. Network failure: the existing "Reconnecting" retry UI. `app/api/auth/silent-refresh/route.ts` is deleted, so no server code forwards user cookies to the API any more |
| (c) Exempt server-to-server refresh with a shared secret header                            | **Rejected.** A long-lived secret shared by two deployments and a standing bypass, while the request still carries the victim's cookies on a navigation an attacker can trigger                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

An attacker who navigates a victim to the restore page gains nothing: our own
script then performs a refresh the victim's browser would perform anyway
(`AuthProvider` refreshes proactively), with the victim's cookies, and its
response is readable only by our origin. The page costs one client render and
two requests on the expired-session path only. Direct versus proxy mode (§1.8)
does not change this analysis; it changes only which origin values arrive.

### 4.6 Implementation choice

| Option                                                             | For                                                                                                                                                  | Against                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. `csrf-csrf` 4.0.3** (pin exactly)                             | Named by the NestJS docs for Express; session binding through the required `getSessionIdentifier`; length-prefixed message                           | **Verified in the published 4.0.3 build**, not only on `main`: `dist/index.cjs` from the npm tarball (via jsDelivr; SHA-256 prefix `d370567b7bb5918c`) compares the HMAC with `===` (line 116) and the cookie and header tokens with `!==` (line 132), and never calls `timingSafeEqual`. It is a double-submit design that requires a CSRF cookie, which a session-bound stateless token does not need. It has no hook to replace the comparison. Last release 2025-05-27 |
| **B. In-house module (`node:crypto`, about 150 lines plus tests)** | Meets every OWASP point in §4.4 exactly; binds to the existing `familyId`; no cookie for sessions; no new dependency; replaces the dead code in §1.1 | Ours to maintain: the format, secret rotation and tests in §5 (T-SEC, mutation check) carry that burden                                                                                                                                                                                                                                                                                                                                                                    |
| C. NestJS >= 12.1 built-in (`app.enableCsrfProtection()`)          | Framework-maintained                                                                                                                                 | The repository is on NestJS 11.2.7 and the feature needs 12.1 or later. **Not recommended here**: an upgrade is a separate engineering decision, not a means to obtain CSRF protection                                                                                                                                                                                                                                                                                     |

**Decision: B**, as `src/auth/csrf/` (token service, origin policy, credential
resolver, guard, route-policy decorator). Revisit only if a maintained library
on the current stack offers constant-time, session-bound, cookie-less tokens.

### 4.7 Rollout: `CSRF_MODE`

`CSRF_MODE` takes `enforce` or `report`; **unset means `enforce`** (Joi
`valid('enforce', 'report').default('enforce')`); any other value fails startup
validation. Tests, CI and staging set `enforce` explicitly.

| Check                                                                               | `enforce`                                     | `report`                                                                               |
| ----------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| Origin and Fetch Metadata (§4.3)                                                    | 403 `CSRF_ORIGIN_REJECTED` before the handler | allow; log `check=origin` and the step that failed                                     |
| Token on P1, logout, Rule B, R1 cookie mode (§4.4)                                  | 403 `CSRF_INVALID` before the handler         | allow; log `check=token` and the failed step (missing, malformed, kind, iat, sid, mac) |
| Pre-session token on L1 browser requests                                            | 403 `CSRF_INVALID`                            | allow; log                                                                             |
| No `Set-Cookie` for signal-free L1 and R1 requests                                  | cookies omitted                               | cookies set as today; log `would_omit_cookies`                                         |
| Malformed Authorization header no longer falls back to the cookie (§4.1 row 3)      | 401 / anonymous                               | today's fallback kept; log `authz_header_fallback`                                     |
| Browser `POST /auth/verify-email` issues no session (§4.8)                          | no cookies, no tokens                         | cookies as today; log                                                                  |
| Token endpoint, `fid` claim, CORS header, side-effect-free `GET /auth/verify-email` | always on                                     | always on (additive or independent of the web client)                                  |

**Report logs** are one structured line per would-be rejection, through the
existing logger with the request's `correlationId`, containing only: route
template (not the raw URL, whose query may carry a verification token), method,
auth mode, policy, check, reason, `Sec-Fetch-Site`, `Origin` (at most 200
bytes), the origin part of `Referer` (never the full value), and the decision.
Never the CSRF token, cookies, `Authorization`, bodies or query strings. T-RM
asserts each exclusion.

**Why production report is justified** (the task rule: only for a live
compatibility problem): the live web client sends no token today, and web
(Vercel) and backend (Render) deploy separately, so enforcing before the web
deploy would break every web write.

**Sequence**

1. Backend deploy, production explicitly `CSRF_MODE=report` (staging `enforce`):
   CORS header, token endpoint, `fid` claim, guard, the verify-email GET fix.
2. Web deploy: interceptor, session-restore page, verify-email confirmation
   page, `EnterpriseForm` change. Every combination is safe: old web on a report
   backend works; new web on a report or enforce backend works; old web on an
   enforce backend never occurs because step 3 follows step 2.
3. Observe for at least 7 days (a full weekly traffic cycle; many 24 h token and
   15 min access-token lifetimes).
4. Set `CSRF_MODE=enforce` (an environment change by the deployment owner;
   nothing in this task changes production settings).

**Exit criteria**, all over the trailing 7 days and starting 24 h after the web
deploy:

- zero would-be rejections whose `Origin` (or `Referer` origin) is in
  `CSRF_TRUSTED_ORIGINS`;
- zero `would_omit_cookies` lines from requests that later present web session
  cookies (that would mean a proxy strips `Origin` and `Sec-Fetch-*`, Q1);
- zero `authz_header_fallback` lines;
- staging, in `enforce`, passes the merchant and admin end-to-end flows and the
  T-M fixtures;
- remaining would-be rejections (untrusted origins) reviewed and explained.

**Rollback:** set `CSRF_MODE=report` (environment change and restart, no code
revert). Full rollback reverts the guard-registration commit. A web rollback
while in `enforce` must first set `report`.

**Mobile, stated honestly.** Compatibility is derived from source and React
Native's networking code (§2.3), not from the builds installed on devices. The
repository has no release-to-commit mapping (`VERSION_NAME` is injected at
build, `android/app/build.gradle:141-142`; one tag, `pre-next16-baseline`), and
history starts on 2026-01-05 while the project folder dates from 2025-08-22, so
builds made before the first commit are not covered by the
`git log -S withCredentials` evidence. Report-mode logs of signal-free requests
and the T-M fixtures are the evidence before `enforce`; Q3 asks for the
installed versions.

### 4.8 Email verification: GET and POST lifecycle (decision D)

Facts: the email links to the **web page**
`WEB_FRONTEND_URL/verify-email?token=<t>` (`email.service.ts:159`). On Android,
App Links for `toofreshtowaste.com/verify-email` open the app instead
(`AndroidManifest.xml:77-83`), whose `VerifyEmailScreen` posts the token and
signs in from the body tokens (`VerifyEmailScreen.tsx:56-64`). In a browser the
page auto-posts on load (`page.tsx:57-87`). The backend `GET /auth/verify-email`
is not linked from any code in the repository; it remains reachable for any
older email. Tokens expire after 24 h (`auth.service.ts:171,886`), and a used
token cannot be replayed because the lookup requires `isEmailVerified: false`
(`users/user.service.ts:464-483`).

The threat: an attacker registers, takes the link for their own account, and
gets the victim to open it. Whoever completes the verification is signed in as
the attacker (login CSRF). A pre-session token cannot stop this, because the
confirming request really does come from our own page. A link scanner that
renders the page also consumes the token today.

**Lifecycle:**

1. **Web page `GET /[locale]/verify-email?token=`** performs no request on load.
   It shows a "Confirm my email address" button. The response carries
   `Referrer-Policy: no-referrer` (the token is in the URL), `noindex` and
   `Cache-Control: no-store`. Scanners and prefetchers that fetch or even render
   it change nothing.
2. **On click**, the page fetches a token (`GET /auth/csrf-token`: kind `p`, or
   `s` when already signed in) and sends `POST /auth/verify-email { token }`
   with `X-CSRF-Token`.
3. **Backend `POST /auth/verify-email`, browser path** (any browser signal or
   cookie): origin check (§4.3), then token kind `p` or `s` (§4.4), then
   `verifyEmailByToken`. It returns `{ verified: true }` and **sets no cookies
   and returns no tokens**. The page offers "Sign in". If the browser is already
   signed in as that user, it simply continues.
4. **Backend `POST /auth/verify-email`, signal-free path** (released mobile):
   unchanged, body tokens and no cookies, so the installed app keeps working.
5. **Backend `GET /auth/verify-email?token=`**: no verification and no cookies.
   It answers 302 to `WEB_FRONTEND_URL/verify-email?token=<re-encoded>` (or
   `?status=error` without a token) with `Cache-Control: no-store` and
   `Referrer-Policy: no-referrer`. This also removes the 365-day refresh cookie
   defect (§1.4).
6. **Expiry or reuse**: an expired or already-used token gives the existing
   `VERIFICATION_TOKEN_INVALID`; the page offers sign-in and "resend".

**Why no session from the browser path:** this is the only option that closes
login CSRF by link. Cost: a browser user signs in once after verifying.
Registration never issued a session (§1.5), so no session is lost. The
alternative, auto-login only when a binding cookie set at registration is
present in the same browser, keeps auto-login for the same-browser case but adds
a cookie and a registration change. It is recorded as the fallback if product
rejects the extra sign-in (D3, category 4).

The mobile equivalent (an attacker's App Link signs the app into the attacker's
account) needs a confirmation screen in a new mobile release. It is out of scope
here and recorded as R-MOB-1.

---

## 5. Integration test plan

**Harness.** Tests boot a Nest application with `Test.createTestingModule`, the
real `AuthModule`, the global `CsrfGuard`, the real `JwtStrategy`, the real auth
controllers and a probe controller that writes to MongoDB. They use
`app.listen(0)` and native `fetch`, as
`src/analytics/controllers/__tests__/business-metrics-resolved-from-period-http.spec.ts`
does. Side effects are asserted against the real replica set through
`MONGO_TEST_URI` (`pnpm test:db`). Coverage comes from the static route walker
(`test/security/route-inventory.ts`). Guard unit tests alone do not count.

| ID         | Case                                                                                                                                                                                                                                                                                                      | Proves                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| T-P1       | Cookie-auth `POST`/`PATCH`/`DELETE` with no, malformed, expired and other-session tokens -> 403 `CSRF_INVALID`                                                                                                                                                                                            | Token required and bound       |
| T-P2       | The same rejected requests leave the database unchanged and the probe handler is never called                                                                                                                                                                                                             | Rejection precedes the handler |
| T-P3       | Valid token and allowlisted `Origin` -> success, on a real merchant route and a real admin route                                                                                                                                                                                                          | Happy path                     |
| T-P5       | Each row of the §4.1 table on a protected route **and** a `@Public` optional-auth route: valid Bearer without token succeeds; invalid Bearer plus valid cookies -> 401 / anonymous; `Bearer`, `Bearer `, `Basic x`, `Bearer a b c` plus valid cookies -> 401 / anonymous; a spy proves no cookie was read | Rule A invariant               |
| T-P6       | First request 403 `CSRF_INVALID`, retry with a fresh token succeeds, the handler ran exactly once                                                                                                                                                                                                         | Retry safety                   |
| T-P7       | A token stays valid after refresh (`fid` stable); a token from family A is rejected with family B's cookie; after logout the browser's cleared cookies authorise nothing; an access token without `fid` is rejected                                                                                       | Lifecycle                      |
| T-P8       | **Inventory:** every unsafe route from `collectRoutes()` resolves to a policy; an undecorated `@Public` unsafe route fails                                                                                                                                                                                | Rule D                         |
| T-P9       | Token format: wrong version; kind not allowed for the route; `iat` in the future or older than 24 h; 42- and 44-character segments; `+`, `/` or `=`; duplicate header; 129-byte header; `CSRF_SECRET_PREVIOUS` accepted when set, rejected when unset                                                     | §4.4 steps 1-6                 |
| T-O3       | Every row of the §4.3 table, including `Origin: https://toofreshtowaste.com/`, upper-case scheme, `https://toofreshtowaste.com.evil.example`, a sibling subdomain with `same-site`, Referer-only, neither header, an unknown `Sec-Fetch-Site`, and a spoofed `X-Forwarded-Host` that changes nothing      | §4.3                           |
| T-L1..L5   | Login family: a browser request without a pre-session token is rejected; with one it succeeds, the pre-session cookie is deleted, a new `csrfToken` is returned and the old one is rejected; a signal-free request succeeds with **no** `Set-Cookie`                                                      | §4.2                           |
| T-R1..R5   | Refresh: body mode without a token succeeds and sets no cookies; cookie mode without a token is rejected; with an `s` token, and with a `p` token, it succeeds; Authorization header plus refresh cookie and no body -> 401 with the cookie unread; concurrent refreshes do not double-rotate             | R1                             |
| T-O1, T-O2 | Logout with and without a token in cookie mode                                                                                                                                                                                                                                                            | P1 on logout                   |
| T-G1       | `GET /auth/verify-email?token=` changes nothing in the database, sets no cookie, and redirects with the token preserved                                                                                                                                                                                   | §4.8 step 5                    |
| T-G2..G5   | Browser `POST /auth/verify-email` without a token -> 403 and the user stays unverified; with a token -> verified, no `Set-Cookie`, no tokens in the body; second use -> `VERIFICATION_TOKEN_INVALID` and no change; a signal-free request -> body tokens and no `Set-Cookie`                              | §4.8                           |
| T-M1..M4   | **Mobile fixtures** reproducing exactly what `authService.ts` and `apiClient.ts` send today (headers, body, no cookies, no `Origin`): login, refresh, logout, verify-email, an ordinary write - all pass under `enforce`                                                                                  | Released-client compatibility  |
| T-W1..W5   | Konnect GET and POST callbacks with no cookies and no token succeed; a forged `payment_ref` does nothing unless Konnect confirms it; duplicates are idempotent; the subscription webhook likewise. They assert today's verification; the R-PAY-1 checks belong to their own change                        | W1                             |
| T-X1       | CSP report accepted without a token                                                                                                                                                                                                                                                                       | X1                             |
| T-N1       | Public writes need no token; a cross-site browser write that carries cookies is still rejected by the origin rule                                                                                                                                                                                         | N1                             |
| T-RM       | For each row of the §4.7 table: `report` allows and logs, `enforce` blocks; unset means `enforce`; an invalid value fails startup; the log line contains none of the token, cookies, `Authorization`, query string or full `Referer`                                                                      | §4.7                           |
| T-SEC      | Wrong-length and wrong-MAC tokens are rejected without throwing; a missing `CSRF_SECRET`, or one equal to `JWT_SECRET`, `JWT_REFRESH_SECRET` or `COOKIE_SECRET`, fails config validation                                                                                                                  | §4.4                           |
| Web        | The interceptor attaches the header to the API origin only, never to an absolute external URL; one retry, only on `CSRF_INVALID`; the restore page refreshes from the browser and redirects only to relative paths; the verify-email page sends nothing until the button is clicked                       | §4.5, §4.8                     |
| Regression | Full `pnpm test`, `pnpm test:db` (25 suites at baseline), web suites (merchant and admin forms through `apiClient`), mobile suites                                                                                                                                                                        | Nothing else moved             |

**Concurrency and failure paths:** parallel writes sharing one token; parallel
refreshes with one pre-session token; a token endpoint call racing a logout; a
mutation check of every branch of the guard and the origin policy, per
`.claude/rules/testing.md`. **Known limitation:** the local MongoDB runs with
`enableTestCommands: false`, so dropped-connection and uncertain-commit cases
cannot be injected deterministically. They are **not** claimed as tested.

**Route coverage.** The inventory in §3.2 is generated from `collectRoutes()`:
463 routes, of which 234 are unsafe, plus the 2 state-changing GETs found by
scanning every GET handler (§1.6). The table has exactly those 236 rows. The
review corrected one row (`POST /auth/register`, L1 -> N1) and refined four
(`reset-password`, both `verify-email` routes, `refresh`). The only route whose
policy depends on an unconfirmed external fact is
`POST /payments/webhook/konnect` (Q4: Konnect documents only GET); its W1 policy
is safe either way because it relies on no cookie credential.

---

## 6. Risks, files and approval

### 6.1 Current vs proposed

|                                     | Current                                                        | Proposed                                                                     |
| ----------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Cookie-authenticated writes         | SameSite=Lax + CORS only                                       | + exact-origin check + session-bound token                                   |
| Same-site sibling subdomain attack  | **Possible**                                                   | Blocked (exact `Origin` allowlist)                                           |
| Login CSRF                          | Possible (login family; verify-email link through page or GET) | Pre-session token; verification by link never signs a browser in             |
| Bearer clients                      | No CSRF                                                        | No CSRF; malformed or invalid header never falls back to cookies             |
| Mobile                              | Receives unusable cookies                                      | Receives no cookies; otherwise unchanged                                     |
| Token                               | Unbound, `!==`, JWT secret fallback, cookie + body             | Bound to `familyId` or a pre-session, constant-time, own secret, header only |
| Server code forwarding user cookies | `silent-refresh` route                                         | None (client-side restore)                                                   |

### 6.2 Justified exemptions

Only **X1 `POST /csp-report`** (browser-originated by design, carries no
session, writes a log line). Konnect callbacks need no exemption (W1). There is
**no** "all GETs" or "all public routes" exemption.

### 6.3 Files likely to change (implementation, not now)

Backend: `src/auth/csrf/*` (new: resolver, token service, origin policy, guard,
decorator); `src/auth/guards/csrf.guard.ts` and
`src/auth/services/csrf.service.ts` (deleted, replaced);
`src/auth/auth.module.ts`; `src/app.module.ts` (`APP_GUARD`);
`src/auth/strategies/jwt.strategie.ts` (resolver as extractor, `fid` passed
through); `src/auth/services/token.service.ts` (`fid` claim);
`src/auth/auth.controller.ts` (token endpoint, L1, R1, logout cookie reads
through the resolver, `csrfToken` in responses, browser verify-email path);
`src/auth/auth-redirect.controller.ts` (side-effect-free GET);
`src/common/utils/cookie-security.util.ts` (pre-session cookie); `src/main.ts`
(CORS header); `src/config/env.validation.ts` (`CSRF_SECRET`,
`CSRF_SECRET_PREVIOUS`, `CSRF_TRUSTED_ORIGINS`, `CSRF_MODE`); error catalogs
en/fr/ar (`CSRF_ORIGIN_REJECTED`); `.env.example`; `test/security/*` (inventory
test) and the specs in §5.

Web: `src/lib/api-client.ts`; `src/middleware.ts` (redirect target);
`src/app/api/auth/silent-refresh/route.ts` (deleted);
`src/app/[locale]/(auth)/session/restore/page.tsx` (new) and its layout
namespace; `src/app/[locale]/(auth)/verify-email/page.tsx` (button, no
auto-post, headers); `src/components/sections/EnterpriseForm.tsx`; the auth
store and provider (token reset on login, logout and cross-tab); message keys in
en/fr/ar. Mobile: **none.**

### 6.4 Risks

| Risk                                                            | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web breaks if `enforce` precedes the web deploy                 | Report window and ordered rollout (§4.7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Wrong `CSRF_TRUSTED_ORIGINS` blocks all web writes              | Staging in `enforce`; report logs show rejected origins before production enforces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Proxy mode strips `Origin` and `Sec-Fetch-*`                    | Q1 before `enforce`; detected by the `would_omit_cookies` and origin exit criteria; the `Referer` fallback helps only if `Referer` survives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Existing sessions after deploy                                  | Access tokens issued before deploy lack `fid` and fail §4.4 step 5; in `enforce` the client sees `CSRF_INVALID`, re-fetches, gets a token bound through the refresh cookie and, after the next refresh, a `fid` access token. At most one extra round trip per web user within 15 min of deploy, and none at all while in `report`                                                                                                                                                                                                                                                                                                                                                 |
| Unknown mobile builds in the field                              | T-M fixtures and report-mode logs of signal-free requests before `enforce` (Q3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Restore page regression                                         | Web tests (§5); the old route can be restored by reverting one web commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **R-AUTHZ-1 (separate, urgent): anonymous admin sign-up**       | `POST /users` is `@Public` (`users/user.controller.ts:59-60`), `CreateUserDto.role` accepts any `UserRole` (`users/DTO/create-user.dto.ts:67-69`), and `users/user.service.ts:311` spreads the DTO into the new user (`...createUserDto`) with only `status: PENDING`. Read in code, **not reproduced**: `POST /auth/resend-verification` mails `PENDING` users (`MAILABLE_STATUSES`, `auth.service.ts:107`), and verification sets `ACTIVE` (`user.service.ts:503-509`) and signs in (`auth.service.ts:272`). Owner: backend/security owner (you). Release implication: **fix before the next production release**, independently of this design. Not changed here (out of scope) |
| **R-PAY-1 (separate): Konnect currency and wallet not matched** | The amount is matched; the documented `token` (currency) and `receiverWallet` of the confirmed payment are not, because `KonnectPaymentDetails` omits them (§3.1). The fix reads documented response fields only and changes no provider contract. Owner: payments owner (you). Release implication: does not block this design or its rollout; schedule as its own payments change, and complete it before the next release that touches payments. Exposure until then is limited by every payment being initiated server-side with `TND` and our wallet                                                                                                                          |
| R-AUTH-2: access JWTs not revocable                             | `JwtStrategy.validate` ignores `ver` and family revocation, so an access JWT lives until `exp` (15 min) after logout or revocation. Bounds §4.4; separate authentication change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| R-MOB-1: mobile login CSRF through an App Link                  | The app signs in from any verification link it opens (`VerifyEmailScreen.tsx:56-64`). Needs a confirmation screen in a mobile release; out of scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Related, out of scope                                           | Socket.IO cookie auth without an Origin check (CSWSH); newsletter route allows a missing `Origin`; session cookie unreadable (§1.4); subscription verify returns other merchants' ids; `CORS_ORIGINS` may contain `regex:` entries; `verifyEmail` "clears" its token by assigning `undefined`, which Mongoose drops, so the hash stays stored (replay is still blocked by the `isEmailVerified: false` filter)                                                                                                                                                                                                                                                                     |
| Untested failure modes                                          | Dropped connection and uncertain commit (no fail points locally)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### 6.5 Configuration

| Variable               | Required              | Notes                                                                                            |
| ---------------------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| `CSRF_SECRET`          | yes, all environments | >= 32 random bytes; differs from the JWT and cookie secrets; CI secret store, never committed    |
| `CSRF_SECRET_PREVIOUS` | no                    | rotation window only                                                                             |
| `CSRF_TRUSTED_ORIGINS` | yes in production     | exact serialized origins, no regex; each must also be a CORS origin                              |
| `CSRF_MODE`            | no                    | default `enforce`; production `report` only during §4.7 step 3, set explicitly, with an end date |

### 6.6 Commands for implementation

`pnpm --filter @foodwaste/backend check:all`,
`pnpm --filter @foodwaste/backend test:db` (needs the local replica set),
`pnpm --filter @foodwaste/web test`, `pnpm --filter @foodwaste/web build`,
`pnpm --filter @foodwaste/web check:design` (new pages),
`pnpm --filter @foodwaste/mobile test`, `pnpm type-check`; `pnpm check:lockfile`
only if a manifest changes (option B adds no dependency). Requires services or
credentials not available locally: staging verification of `Origin` forwarding
and `CSRF_TRUSTED_ORIGINS`; device checks of released mobile builds.

### 6.7 Open questions

Categories: **1** answerable from repository evidence; **2** answerable from
non-production build or release metadata; **3** needs confirmation from you or
an authorized deployment or provider-configuration owner; **4** needs a separate
security or product decision. Categories 1 and 2 were resolved during the review
(§8.2). These remain:

| #   | Question                                                                                                                                                    | Cat. | Why it matters                                                                      | Safe verification (no production access by me)                                                                                                                                                                                                                  | Kind                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Q1  | Is the deployed web in direct or proxy mode (`NEXT_PUBLIC_API_URL`), and in proxy mode does Vercel forward `Origin`, `Referer` and `Sec-Fetch-*` unchanged? | 3    | Decides which values reach §4.3; if stripped, every web write fails under `enforce` | You read the Vercel project variable. In staging, deploy the backend in `report` and read the logged `Origin`/`Sec-Fetch-Site` for a web write; or open the browser's network panel on production and compare request headers sent with those logged in staging | Deployment prerequisite      |
| Q2  | Exact production web origins (`www`? preview domains? the Render API host?)                                                                                 | 3    | Values of `CSRF_TRUSTED_ORIGINS`; a missing origin blocks writes                    | You list Vercel domains and the Render service URL from their dashboards; confirm against report-mode logs before `enforce`                                                                                                                                     | Deployment prerequisite      |
| Q3  | Which mobile builds are installed, and from which commits, including any built before 2026-01-05?                                                           | 3    | Field compatibility is inferred from source, not observed                           | You export installed versions from Play Console statistics; map each `versionName` to a build record; report-mode logs of signal-free requests confirm no cookie or browser signal                                                                              | Deployment prerequisite      |
| Q4  | Does Konnect ever call the order webhook with POST, and with which parameters?                                                                              | 3    | Whether `POST /payments/webhook/konnect` can be retired; W1 is safe either way      | Ask Konnect support, or inspect the sandbox account's webhook delivery log for a test payment                                                                                                                                                                   | Non-blocking                 |
| Q5  | Does the configured Konnect account honour `silentWebhook: true` (no payer redirect to the webhook)?                                                        | 3    | Confirms the payer's browser never reaches the callback; W1 is safe either way      | Make a sandbox payment and watch the browser's redirect chain                                                                                                                                                                                                   | Non-blocking                 |
| D3  | Browser email verification without auto sign-in (§4.8), or the binding-cookie fallback?                                                                     | 4    | UX: one extra sign-in after verification                                            | Product decision                                                                                                                                                                                                                                                | Blocks web verify-email work |
| D6  | Fix R-AUTHZ-1 before this work, and R-PAY-1 as its own change?                                                                                              | 4    | Both are outside this document's permitted changes                                  | Your decision; each needs its own branch and tests                                                                                                                                                                                                              | R-AUTHZ-1 blocks release     |

Former D4 (silent refresh) and D5 (library) are resolved by §4.5 and §4.6 and
need only your approval of this design.

---

## 7. Sources

- OWASP Cross-Site Request Forgery Prevention Cheat Sheet -
  https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
  (signed double-submit bound to session; constant-time comparison; Fetch
  Metadata; origin fallback; `Origin: null`; pre-session login tokens; SameSite
  as defence in depth)
- W3C Fetch Metadata Request Headers - https://www.w3.org/TR/fetch-metadata/
  (`Sec-Fetch-Site` is computed over the request's whole URL list, so a redirect
  chain that touched a cross-site URL stays `cross-site`; `none` only for
  user-initiated navigations)
- NestJS, Security - CSRF - https://docs.nestjs.com/security/csrf (built-in
  protection from v12.1; `csrf-csrf` for Express); NestJS request lifecycle -
  https://docs.nestjs.com/faq/request-lifecycle (global guards run before
  controller and route guards)
- `csrf-csrf` 4.0.3 - https://github.com/Psifi-Solutions/csrf-csrf (README
  options); the published build
  https://cdn.jsdelivr.net/npm/csrf-csrf@4.0.3/dist/index.cjs (the `main` entry
  of the 4.0.3 `package.json`; SHA-256 prefix `d370567b7bb5918c`; `===` on the
  HMAC at line 116, `!==` on the tokens at line 132)
- Konnect, Initiate payment -
  https://docs.konnect.network/docs/en/api-integration/endpoints/initiate-payment
  (webhook is a GET; `silentWebhook`; `successUrl`/`failUrl`); Konnect, Get
  payment details -
  https://docs.konnect.network/docs/en/api-integration/endpoints/get-payment-details
  (response carries `token` and `receiverWallet`; rely on the payment status)
- Installed sources read: `passport-jwt` 4.0.1 `lib/extract_jwt.js`,
  `lib/auth_header.js`; `cookie-parser` 1.4.7 `index.js`; `react-native` 0.87.1
  `NetworkingModule.kt`, `RCTNetworking.mm`

---

## 8. Design-readiness review (2026-10-10)

Reviewed against the six-section brief and questions A-G, on
`feat/csrf-protection` at `785de04e`, without changing any other file.

### 8.1 Corrections made to this document

| Was                                              | Now                                                                                                                  | Evidence                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `POST /auth/register` sets session cookies (L1)  | Issues nothing (N1); L1 has 4 rows, N1 21                                                                            | `auth.controller.ts:92-175` (no `@Res`), `auth.service.ts:228-233` |
| The verify-email risk is the backend GET         | The emailed link is the web page, which auto-posts on load; both are redesigned (§4.8)                               | `email.service.ts:159`, `verify-email/page.tsx:57-87`              |
| Token `rand.mac`, with `iat` only inside the MAC | `v1.kind.iat.rand.mac`: the server cannot verify a MAC whose inputs it does not receive                              | §4.4                                                               |
| "After logout an old token authorises nothing"   | Withdrawn: access JWTs live until `exp`; stated as a limit (R-AUTH-2)                                                | `jwt.strategie.ts:49-54`                                           |
| The guard decides the mode after authentication  | Global guards run before `JwtAuthGuard`; the guard verifies the cookie itself through the shared resolver            | NestJS request lifecycle (§7)                                      |
| Malformed Authorization -> 401 everywhere        | 401 on protected routes, anonymous on `@Public` routes; cookies never read in either                                 | `jwt-auth.guard.ts:25-42`                                          |
| Silent refresh: option (a) recommended           | (a) rejected as a confused deputy; (b) client-side restore chosen                                                    | §4.5, W3C Fetch Metadata (§7)                                      |
| Cookie-mode refresh needs a session-bound token  | Also accepts a pre-session token: the development refresh cookie is path-scoped and never reaches the token endpoint | `cookie-security.util.ts:140`                                      |
| `csrf-csrf` comparison read from `main`          | Confirmed in the published 4.0.3 build                                                                               | §4.6                                                               |
| Currency check as open question Q5, "not CSRF"   | Separate payment-integrity risk R-PAY-1 with owner and release implication; Konnect documents the fields needed      | §3.1, §6.4                                                         |
| `CSRF_MODE` described in general terms           | Per-check `enforce`/`report` table, log field allowlist, measurable exit criteria                                    | §4.7                                                               |
| `reset-password` "verify at implementation"      | Verified: issues no cookies or tokens                                                                                | `generateTokenPair` callers (§1.5)                                 |
| Not recorded                                     | R-AUTHZ-1, anonymous admin sign-up (separate, urgent)                                                                | §6.4                                                               |

### 8.2 Questions resolved from evidence (categories 1 and 2)

| Question                                                                      | Answer                                                                                                                                                       | Cat. |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| Is `familyId` unpredictable, per-session, stable, and free of attacker input? | Yes (§1.5 lifecycle table, §4.4)                                                                                                                             | 1    |
| Do the optional-auth public writes use cookie identity?                       | No: `POST /users` and `POST /organizations/invitations/accept` read only the body                                                                            | 1    |
| Does `register` or `reset-password` issue a session?                          | No                                                                                                                                                           | 1    |
| Where does the verification email point; can a used token be replayed?        | The web page; replay is blocked by `isEmailVerified: false`                                                                                                  | 1    |
| Does the released mobile client send a malformed Authorization header?        | Not from current source: it sends one only when a Keychain token exists (`apiClient.ts:235-236`)                                                             | 1    |
| Did any mobile code in history enable cookies?                                | No: `git log -S withCredentials` and `-S "credentials: 'include'"` over `apps/mobile` are empty. History starts 2026-01-05                                   | 2    |
| Is there release-to-commit metadata for mobile?                               | No: `VERSION_NAME`/`VERSION_CODE` come from the CI environment (`build.gradle:141-142`); one tag (`pre-next16-baseline`). Field versions therefore remain Q3 | 2    |
| Does `csrf-csrf` 4.0.3 as published compare in constant time?                 | No (§4.6)                                                                                                                                                    | 2    |
| Does Konnect expose currency and wallet on the confirmed payment?             | Yes, `token` and `receiverWallet` (Konnect docs, §7)                                                                                                         | 1    |

Categories 3 and 4 are in §6.7 with their verification procedures. Q1-Q3 are
**deployment prerequisites for switching to `enforce`**, not gaps in the
code-level design: the design specifies exact behaviour for every value they
could take.
