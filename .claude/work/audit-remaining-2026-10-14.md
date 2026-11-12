---
status: done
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
- [x] Redis cutover itself: owner, `docs/runbooks/redis-migration.md`. Done
      2026-10-16, verified from the 20:20 UTC boot (`noeviction`, no auth
      errors, readiness 200); 7-day clean-up of Redis Cloud due 2026-10-23.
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
13. **2026-10-14 - Five recorded findings fixed on `fix/recorded-findings`, each
    reproduced on the old code against a real MongoDB first.** Payout retry,
    listing streak, season goal, referral expiry, waitlist date. Every guard was
    mutation-checked (removed, suite went red, restored).
14. **2026-10-14 - Streak settled from dates, not by the nightly job.** Pure
    functions in `sustainability/utils/listing-streak.ts`; the listing, the job
    and the dashboard read all use them. Parity with the old job is asserted
    against an independent copy of it, gaps 1-10 x freezes 0-3. Rejected: making
    the job replay missed nights - it would still lose to a listing that lands
    first.
15. **2026-10-14 - Season progress counts only in-season bags.** Swapping the
    cron's checks alone was rejected: bags saved after the end still counted
    while the cycle stayed ACTIVE, so the goal could be met late. `expireCycle`
    refuses a met goal in the same write, and reads a missing target as the
    schema default.
16. **2026-10-14 - Referral sweep waits the queue TTL (24 h).** Completion is
    judged by `completedAt`; expiring at the deadline dropped in-time sales
    still in the queue. The completion filters enforce the real deadline; the
    stats view hides overdue referrals meanwhile. The season cron was left as
    is: a 24 h grace there would show an ended season as running, a product call
    (see Known limits).
17. **2026-10-14 - Business referral completion made claim-first**, as the
    friend path: it read, paid, then saved, so two sales confirmed together paid
    twice and lost a count (reproduced). A failed bonus payment is now logged
    with the referrer and referred ids and does not stop the other referrers.
18. **2026-10-14 - Waitlist date removed, not replaced.** "Launching soon" was
    rejected: the app is already installable, so it would be as untrue.
19. **2026-10-16 - Payouts claim before they transfer (PROCESSING).** Closes the
    "Payout, before real transfers" known limit below. A run moves its entries
    to PROCESSING under its own `payoutAttemptId` in one write, then transfers,
    then writes PAID_OUT / FAILED scoped to that claim. An overlapping run
    (manual trigger, expired 30-minute lock) finds nothing to claim, so the lock
    TTL no longer guards money. Rejected: renewing the lock TTL, which still
    pays twice when the lock is lost for any other reason.
20. **2026-10-16 - Correction to the 2026-10-14 retry fix: a transfer that
    throws is an unknown outcome, not a failure.** It was counted as a failed
    attempt and retried. A connection reset after the bank accepted a transfer
    throws the same way, so a retry could pay twice. It now stays PROCESSING,
    uncounted, and the nightly `reportStuckPayouts` names it until an admin has
    checked the bank by its attempt id. Same for a transfer that was sent but
    whose PAID_OUT write failed (its log line carries the transfer reference). A
    failure before the transfer releases the claim. Production behaviour is
    unchanged while `executeBankTransfer` is a stub that never throws. Known
    limit: resolving a stuck claim is a manual database edit; an admin action is
    needed before real transfers.
21. **2026-10-16 - Daily restore-verified backup in GitHub Actions (F-06).**
    `db-backup.yml` + `scripts/ci/db-backup.sh`: read-only user, restore into a
    throwaway `mongo:8.0.34` (the production version) with dumped == restored
    and 0 failed, then age-encrypted to the owner's public key, 30-day artifact.
    Rejected: storing a symmetric passphrase in GitHub (GitHub could then read
    every backup); Atlas paid tier (cost, deferred); weekly (RPO of a week for
    orders and payments). About 3 CI minutes a day.
22. **2026-10-16 - Local development no longer points at production.**
    `apps/food-waste-backend/.env` had production MongoDB, Redis Cloud, Sentry
    environment `production` and a live Resend key, so every local `pnpm dev`
    was a second production backend running the crons and taking queue jobs. Now
    local Docker (`foodwaste`, Redis on localhost), Sentry `development`.
    Resend, Firebase and Supabase still point at the real projects (owner, a
    separate dev project each, later).

## New findings (not fixed here)

Fixed on `fix/recorded-findings` (Decisions 13-18): payout retries, streak
freeze, voting order, referral expiry, waitlist date. Kept below as found.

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

## Known limits found by the review of fix/recorded-findings (not fixed)

- **Payout, before real transfers:** a transfer that succeeds and whose ledger
  write then fails is transferred again next run; the PAYOUT lock TTL (30 min)
  is not renewed, so a longer batch can overlap a manual run. Both need a
  claim-first PROCESSING state with recovery. Dormant while transfers are
  simulated. Entries that exhaust 3 attempts are now logged, not surfaced in any
  admin view.
- **Season:** an in-season bag whose event arrives after the cron expired the
  cycle is not counted. The activation seed uses points-history time, the live
  path completion time. A bag in flight while an admin activates a backdated
  cycle can be counted by both.
- **Loyalty listener:** a throw mid-handler skips the later steps for that order
  and the message is ACKed (pre-existing).

## Open questions

- **Blocking for deploy (owner, read-only check):** is any voting cycle ACTIVE
  with `cycleEndDate` in the past? Its progress may include post-end bags
  counted by the old code, and the new cron would open its ballot instead of
  expiring it.
- **Web is not live:** `toofreshtowaste.com` is still aliased to
  `dpl_8VvC7VjQna9ZE7HiUt533KAgRYuk` (8423472e, 2026-10-09). Production builds
  since then are READY but were never assigned the domain. Until a current build
  is promoted, do NOT run `docs/runbooks/access-token-keys.md`: the served
  middleware has no ES256 support and every session would be rejected.

## Status note (2026-11-12)

Closed on code evidence in `open-work-2026-11-12.md`: every task is checked and
the work is on master. Its gate ran when it merged; it was not re-run for this
note.
