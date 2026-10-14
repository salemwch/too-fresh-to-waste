---
status: in-review
scope: cross-app
gate: >-
  backend check:ts, check:lint, check:format, test:ci, test:db, build, boot
  smoke; web type-check, lint, test, build, check:design; email-templates build;
  knip:strict; check:jest-floors; adversarial review
  (.claude/rules/adversarial-review.md)
---

# Remaining audit items, Redis move, email localisation (2026-10-14)

## Intent

Finish the open items of the 2026-10-12 production-readiness audit (F-04, F-07,
F-10, F-16, F-22), prepare the Redis move to Render Key Value, localise
transactional email (fr, ar with RTL), and keep the public Heroes Wall deferred.
Owner rules for this session: no commit, push, merge, deploy, or production
setting change; nothing that costs money.

## Constraints

- Security controls are never weakened to clear a finding.
- English email and notice wording is preserved exactly; French and Arabic keep
  its meaning (expiry times, reasons, what the reader can still do).
- Real MongoDB/Redis integration tests; every fix mutation-checked.

## Findings: verdict and evidence

| Finding                           | Verdict                                                                                                                 | What was done                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F-22** web CSP                  | Confirmed (live header 2026-10-14: `img-src … http://localhost:*`)                                                      | CSP moved to `apps/web/content-security-policy.js`, built per environment. Production has no localhost source; backend images allowed through the API origin. `'unsafe-eval'` kept: Google documents it as required by the Maps JS API in both CSP styles, and a CSP is per document so it cannot be scoped to the one map page. Tests read the header the real `next.config.js` emits. |
| **F-07** signing secret in Vercel | Confirmed in code (`middleware.ts` HS256 with `JWT_SECRET`)                                                             | ES256 access tokens behind optional `JWT_ACCESS_PRIVATE_KEY`/`JWT_ACCESS_PUBLIC_KEY`; edge verifies with the public key; legacy HS256 accepted during the switch (`JWT_ACCEPT_LEGACY_HS256`). Unset = today's behaviour. Rollout: `docs/runbooks/access-token-keys.md`. Exposure ends only after the owner runs it.                                                                     |
| **F-04** API on Render Free       | Confirmed (Render API 2026-10-14: `plan: free`)                                                                         | Root fix is a paid always-on instance (~$25/mo): **blocked by cost** (owner rule). Code side verified: every one of the 31 scheduled jobs selects work by state, so a missed tick is late, not lost, except those listed under "New findings".                                                                                                                                          |
| **F-10** no staging               | Confirmed (`api-staging.toofreshtowaste.com` does not resolve)                                                          | Infrastructure decision for the owner. Free path: Render free web service + Atlas M0 + the Redis Cloud free database freed by the Redis move (Render allows one free Key Value per workspace, which production takes). Not created: creating services is outside this session's rules.                                                                                                  |
| **F-16** Vercel plan              | Confirmed by the repo's own record (`docs/runbooks/README.md`: "Vercel (Hobby)"); Vercel's Hobby plan is non-commercial | Owner: move to Pro (~$20/mo) before commercial launch. **Blocked by cost.**                                                                                                                                                                                                                                                                                                             |

## Tasks & Acceptance

- [x] F-22 CSP fixed and tested (6 tests, mutation-checked).
- [x] F-07 code: ES256 signing/verification across HTTP, WebSocket, logout and
      the edge; boot-time key validation; runbook. Backend unit 20 + env 6; web
      middleware 32; real-HTTP auth suite run in both token modes (164).
- [x] Redis: inventory of every consumer; no AUTH when there is no password;
      `REDIS_URL` and the access-token private key redacted from Sentry (one
      shared list); eviction policy logged at startup (error if not
      `noeviction`); revoked sessions rebuilt when Redis reconnects (a free Key
      Value restarts empty); dev compose `noeviction`; cutover runbook.
- [ ] Redis cutover itself: owner, `docs/runbooks/redis-migration.md`.
- [x] Email localisation: catalog in `packages/email-templates` (6 templates)
      and `notifications/i18n/notification-copy.ts` (approval, rejection,
      status, trial, account status, wrapper); `lang`/`dir` on every email;
      language captured from Accept-Language at sign-up, sign-in, Google sign-in
      and refresh into `User.preferences.language`.
- [x] Heroes Wall deferred (below).
- [x] Adversarial review (four lenses, separate agents) on the whole diff; every
      finding fixed or recorded (decisions 7-12, known limits).
- [x] Final gates 2026-10-14: backend check:ts, lint, format, unit 186 suites /
      3,106 passed, test:db 36 suites / 758 passed, build, boot smoke (8 s); web
      type-check, lint, format, check:design, 60 suites / 1,483 passed, build;
      email-templates build; knip:strict; floors raised (backend unit 3,106,
      integration 758, web 1,483). Not committed (owner rule).

## Decisions

1. **2026-10-14 - F-07: asymmetric tokens, not presence-only routing.** The
   audit offered either. Presence-only would have removed edge verification,
   which web rule 3 and the middleware contract tests require ("Both layers are
   required"). ES256 keeps verification and leaves Vercel with a key that cannot
   sign. ES256 rather than EdDSA: jsonwebtoken (Nest's signer) does not
   implement EdDSA.
2. **2026-10-14 - Keys pass through the per-call `secret` option.**
   `@nestjs/jwt` prefers the module-level secret (JWT_SECRET) over a per-call
   `privateKey`/`publicKey`; found by the real-HTTP suite, now pinned by unit
   tests built like AuthModule.
3. **2026-10-14 - Email language lives in `User.preferences.language`.**
   `NotificationPreference.language` exists but nothing sets it; one store, kept
   current from Accept-Language (the mobile app sends it on every request, the
   web sends the page locale). "No supported language" never overwrites a stored
   one.
4. **2026-10-14 - Notice dates in Africa/Tunis.** They used the server zone (UTC
   on Render), so a trial ending late in the evening showed the previous day.
5. **2026-10-14 - Redis credentials only when present.** Sending
   `AUTH default ""` relies on the server tolerating it; Render's internal URL
   carries none.
6. **2026-10-14 - Heroes Wall stays deferred.** "Heroes" links to `/partners`
   (PR #124). Showing people's names, photos and impact publicly needs an
   explicit opt-in on the account (default off), a public endpoint that exposes
   no id or contact data, and a removal path; none of that is to be rushed.

7. **2026-10-14 - Legacy HS256 is off by default.** Review: a default-on window
   "never closes" if the owner forgets the flag, leaving the old secret able to
   mint tokens. It is not needed for a smooth switch either: an HS256 token is
   refused once and the client refreshes (refresh tokens have their own secret).
   `JWT_ACCEPT_LEGACY_HS256=true` remains an explicit, temporary opt-in.
8. **2026-10-14 - The edge accepts both algorithms while it still has
   JWT_SECRET; one silent refresh, then login.** Review: verifying only ES256 as
   soon as the public key was set opened a window, between the API switching and
   the edge learning the key, in which every token failed at the edge and the
   middleware redirected to silent-refresh in a loop. Now the public key is
   added to Vercel first (both accepted, each by its own key, chosen from the
   token header), and a refreshed token that is still refused sends the user to
   log in (a 30-second marker cookie set by the refresh route). Supersedes the
   "edge verifies ES256 only once the public key is set" behaviour of the first
   pass.
9. **2026-10-14 - Correction to decision 3.** The web refresh used bare axios
   and so sent the browser's own Accept-Language, which would have overwritten
   the page locale every ~13 minutes; it now sends the page locale, and the
   silent-refresh route forwards the locale of the page it returns to. The
   parser now honours `q` weights and exact subtags. MFA and email-verification
   sign-ins also record the language.
10. **2026-10-14 - Sentry redaction by name pattern.** An explicit list missed
    CSRF_SECRET, the encryption key, API keys, MONGODB_URI and RABBITMQ_URL;
    names saying SECRET, PASSWORD, TOKEN, PRIVATE_KEY, API_KEY, ENCRYPTION_KEY,
    DSN or a credential-bearing URL are now redacted, case-insensitively, by one
    function both Sentry setups call.
11. **2026-10-14 - Ended sessions while Redis is rebuilt.** Between a reconnect
    and the end of the rebuild, `isEnded` asks MongoDB; a reconnect during a
    rebuild schedules one more.
12. **2026-10-14 - CSP trusts the configured backend exactly; the localhost
    wildcard is development-only.** Review: filtering localhost out of
    production broke local production builds; the finding was the wildcard, not
    the configured origin. A `wss://` backend URL now maps to its `https://`
    origin for images.

## New findings (not fixed here)

- **Payout retries never pay** (`payout.service.ts:331-334` groups FAILED
  entries, then `processMerchantPayout` selects only `PENDING_SETTLEMENT`,
  `:190-193`). Dormant while `executeBankTransfer` is a stub that always
  succeeds; must be fixed before real transfers.
- **Streak freeze** (`streak.service.ts:105`, `:70-75`): a merchant who lists
  before the next run after missed nights loses the freeze logic; two missed
  nights use one freeze.
- **Voting**: the expiry check runs before the goal check
  (`voting.cron.ts:48,59`), so a goal met before the end date but processed
  after it can be marked EXPIRED.
- **Referrals**: completion does not check `expiresAt`
  (`gamification.service.ts:340,480`); an overdue referral can still pay.
- **Dead-hour jobs on a sleeping instance**: `@Cron` does not replay a tick
  missed while the free instance sleeps; the job next runs at its next scheduled
  time. Trial expiry (00:10 UTC) and the archive purge (05:00 UTC) can slip a
  day; payout retry (02:00 Africa/Tunis) a day; weekly payouts (Mon 08:00
  Africa/Tunis) a week, and never if the instance is asleep at every tick. All
  select by state, so nothing is lost once they run.
- **Waitlist email** promises "Launch date: June 6, 2026", which has passed;
  copy decision for the owner, translated as is.
- **Key rotation** needs multi-key support at the edge and the API (tokens
  already carry `kid`); until then it goes through the HS256 bridge in the
  runbook.
- **Two language stores**: `NotificationPreference.language` is settable but
  unused; emails read `User.preferences.language` only.
- **Notice wrapper footer** says "© 2024" and "because you're subscribed to our
  notifications" on account notices; kept as is, owner to reword.

## Open questions

None blocking.
