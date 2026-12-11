---
status: in-progress
scope: cross-app
gate:
  the gate of each app a task touches (CLAUDE.md Verification Gates); pnpm
  check:lockfile for any package.json; knip:strict before the push
---

# Close every open item

## Intent

Owner, 2026-12-07: no TODO, no half-finished spec, no "in progress" left in the
repo. Every open item in `.claude/work`, every TODO / FIXME in the code and
every document that says something is unfinished is checked against the code:
done in code, it is ticked; not done, it is finished, then ticked; obsolete, it
is closed with the reason; only the owner can do it, it moves to
`docs/owner-checklist.md` and is closed in its spec with a link.

## Constraints

- The audit tables are the inventory, with file:line evidence:
  `close-open-work/audit-specs.md` (the 8 open specs and the three large done
  ones) and `close-open-work/audit-done-specs-code-docs.md` (39 done specs with
  unchecked tasks, code comments, documents). They were read on 2026-12-07 at
  `5cb1f2b3`; each item is checked again in the code before it is changed.
- A spec is closed only with each item ticked, retired with its reason, or moved
  to the owner checklist; `status: done` only then.
- Decisions in old specs are append-only: closing an item adds a dated line, it
  does not rewrite history.
- Real bugs are fixed test-first (red on the old code), as everywhere.

## Owner decisions (2026-12-07)

- Privacy opt-outs (analytics, marketing, location): make them work. A saved
  opt-out stops what it names.
- Account emails: build the security ones (password changed, account locked,
  deletion requested, account restored) and the welcome email.
- Build: merchant social proof, historical sales analytics, organization
  billing. Their open product questions are asked when each starts.
- Not built: the staging environment. Its spec is retired with the reason.
- Owner-only steps go to one file, `docs/owner-checklist.md`, grouped by tool,
  each with exact steps; specs link to it.
- PR #223 (dynamic pricing) merged as `6f6994b8`; its spec is done.

## Tasks & Acceptance

### Wave 1 - close what is already done, obsolete or owner-only

- [x] `dynamic-pricing.md` status done (merged in #223).
- [x] Tick every item the audits found DONE, citing the evidence in a dated
      line. Done 2026-12-07, each claim re-read in the code first; one not
      confirmed and left open: `mobile-untranslated-copy` day boundaries (the
      commission statement month, `merchant-commission.service.ts:179`).
- [x] Retire every OBSOLETE item and spec with its reason
      (`cloud-run-memorystore-migration` items, GitLab, Konnect, the hand-run
      backfill, `staging-environment`). Done 2026-12-07.
- [x] `docs/owner-checklist.md`: every NEEDS OWNER step, grouped by tool; each
      spec item links to it and is closed. Done 2026-12-07; product decisions
      stay open in their specs.
- [x] Delete the stale documents nothing links to
      (`ADMIN-EVENTS-IMPLEMENTATION-SUMMARY.md`,
      `OFFERDETAILS-REDESIGN-SUMMARY.md`, `md-file/EVENT-PUBLISHERS-STATUS.md`),
      after a grep for their names. Done 2026-12-07 for two; the admin events
      summary is linked by its sibling and kept (Decisions).

### Wave 2 - small code fixes (S)

- [x] Delete the middleware files nothing imports (query-performance, security,
      sanitization), after proving no import and no registration. Done
      2026-12-07: no importer at HEAD; Helmet in `main.ts` already sets their
      headers; `.env.example` and `common/README.md` lose their settings.
- [x] `docker-compose.yml`: the Redis password from `${REDIS_PASSWORD}`, not a
      literal. Done 2026-12-07: compose refuses to start without it;
      `scripts/local-db-env.sh` reads it from the root `.env`
      (`local-db-scripts.test.mjs`, 4 cases); the owner step is in
      `docs/owner-checklist.md` (Laptop).
- [x] Comments that say the opposite of the code: "no locale conditional"
      (`tailwind.config.ts`, `web.md`, `layout.tsx`), `user.controller.ts`
      current password. Done 2026-12-07: the font comments name
      `lib/font-stacks.ts` (layout.tsx and DESIGN.md §3.1 were already right);
      the password route says the current password is required, which
      `UpdatePasswordDto` (`@IsNotEmpty`) and `updatePassword` (argon2 verify)
      enforce.
- [x] CSP reports: critical violations to Sentry, the storage TODO removed. Done
      2026-12-07: script-src / object-src / base-uri go to Sentry, one issue per
      directive; query strings are dropped from the log and the event (a reset
      link carries a token). `csp-report.controller.spec.ts`, 13 cases, 3
      mutants caught.
- [x] Merchant commission statement: default month in Tunis time. Done
      2026-12-07: `TimezoneUtil.getStartOfMonth`; real-MongoDB case at 00:30 on
      1 December in Tunis, red on the old line.
- [x] Urgent offers: `hoursUntilExpiry` bounded before it enters the cache key.
      Done 2026-12-07: `offers/utils/urgent-window.util.ts` keeps the window
      within 1-24 hours and the page within 1-100 (a negative limit failed the
      aggregation); the route's `meta` echoes the applied window.
      `urgent-window.util.spec.ts`, `urgent-cache-isolation.spec.ts`.
- [x] Web and shared get a `test:unit`, so pre-push runs their tests. Done
      2026-12-07, and mobile's, which matched an empty `__tests__/unit` and ran
      none of its tests; jest-config got one too. Now run on pre-push: shared
      1,527, web 7,657, mobile 8,408, jest-config 32, all passing.
      `check:lockfile` (`check-manifest-overrides.mjs` rule 6) fails a tested
      workspace with no `test:unit`, or a `test:unit` that passes on zero tests
      (`check-scripts.test.mjs`, 3 new cases).
- [x] Pin the caret ranges (`bull`, `google-auth-library`,
      `@react-native-google-signin/google-signin`). Done 2026-12-07, each at the
      version already resolved (4.16.5, 10.7.0, 16.1.5). The other caret ranges
      in the app manifests are an open question (below).
- [x] The 8 Dependabot alerts (glob, minimatch, fast-xml-parser, terser):
      overrides inside the current major, per `.claude/rules/dependencies.md`.
      Done 2026-12-07: terser 5.51.4 and fast-xml-parser 5.12.1 by override;
      glob and minimatch have no fix inside their majors and reach production
      only through Sentry's build-time plugins, so three more GHSAs are accepted
      (`docs/decisions/dependency-history.md`, 2026-12-07). Verified: install,
      check:lockfile, audit (no high), type-check, every unit suite, web
      production build, mobile release bundle. The GitHub alerts are dismissed
      after the merge (open question below).
- [x] Document fixes: auth.md, offer.md, reviews.md, post-closure-todo.md. Done
      2026-12-07 in Wave 1 (text only); the wishlists in offer.md and reviews.md
      wait for the owner.

### Wave 3 - bugs and missing behaviour (M)

- [x] Admin cancel-reservation never frees bags that customers' orders hold.
      Done 2026-12-07: `cancelReservation` reads the bags open orders hold in
      the same transaction and releases only what is above them; refused with
      `RESERVATION_HELD_BY_ORDERS` ("you can release up to N", en / fr / ar).
      The admin sheet now shows why a reserve or release failed (it showed
      nothing before). `offer-counts-integrity.integration.spec.ts`: 9 cases red
      on the old code, every open, fulfilled and ended status, a mutant counting
      fulfilled orders caught.
- [x] `ProSubscriptionGuard`: the shop the request is about, and the plan's
      status and expiry, not only the tier. Done 2026-12-07: every shop the
      request reads (`resolveEstablishmentScope`, the routes' own rule) must be
      Pro, `paid` and before `subscriptionExpiresAt`; quick-stats and the
      merchant reviews list now narrow to a named shop as the other Pro routes
      do, so the guard and the figures read the same shops.
      `pro-subscription.guard.integration.spec.ts` (22 cases, 10 red on the old
      guard, 5 mutants caught) and two route cases red without the narrowing.
- [x] Query-parameter sanitization that holds under Express 5
      (`query-parameter-sanitization.md`). Done 2026-12-07: the last eight list
      sorts allowlisted; `sort-key-allowlists.spec.ts`.
- [ ] Privacy opt-outs applied: analytics, marketing, location history
      (`privacy-opt-outs.md`, draft: marketing already works through the
      notification preferences; location and analytics wait on the owner's
      opt-in or opt-out answer). 2026-12-07: location history no longer written
      (owner answer); deleting the stored history waits for the owner; analytics
      and personalisation are a later session.
- [x] Account emails: password changed, locked, deletion requested, restored,
      welcome; en / fr / ar. Done 2026-12-07 (`account-emails.md`): the locked
      email for the re-authentication lock only (owner); the welcome for
      consumers.
- [ ] The remaining items the audits list as NOT DONE (web-performance finding
      20, axe checks, route pipes, organization-billing read-only pieces), each
      checked and finished or asked.
- [x] R-MOB-1 verification-link sign-in. Done 2026-12-07: only a link for the
      address this device signed up with (`pendingVerificationEmail`, persisted)
      signs in, verified bound to that address; any other link verifies without
      a session (the one the backend opened is ended) and sends the user to sign
      in. `VerifyEmailScreen.linkSignIn.test.tsx` (11 cases, en and ar, 6 red on
      the old screen) and `authService.verifyWithoutSignIn.test.ts`; two mutants
      caught. Ships with the next mobile release.

### Wave 4 - features (one spec each, own sessions)

- [ ] Merchant social proof (`merchant-impact-social-proof.md`).
- [ ] Historical sales analytics (`historical-sales-analytics.md`).
- [ ] Organization billing (`organization-billing.md`).

## Decisions

- 2026-12-07: inventory by two read-only audits against the code, not by the
  specs' own claims; their tables are kept beside this spec as evidence.
- 2026-12-07: `.claude/work/staging-environment.md` deleted. Owner: the staging
  environment is not built (cost: a paid Render service, its own Key Value and
  an Atlas staging cluster before launch, with no real users yet). Its plan is
  in git history if that changes. Its code half-steps (`render.yaml` staging
  service, Sentry `environment=staging`, a runbook) were never started. One code
  comment still names the file:
  `apps/food-waste-backend/src/common/utils/swagger-document.ts:13`.
- 2026-12-07: deleted as stale after a `git grep` of each name:
  `apps/mobile/md-file/OFFERDETAILS-REDESIGN-SUMMARY.md` (no reference; its
  components are gone, the screen was rebuilt in #222) and
  `apps/food-waste-backend/md-file/EVENT-PUBLISHERS-STATUS.md` (it describes
  RabbitMQ, which is gone; named only in `.claude/work` history and a
  `.gitleaks-known-history.txt` fingerprint of an old commit, which does not
  depend on the file existing). Kept:
  `apps/food-waste-backend/src/admin/ADMIN-EVENTS-IMPLEMENTATION-SUMMARY.md`,
  because `ADMIN-EVENTS-PHASE2-COMPLETE.md:304` links to it; the two go together
  or not at all (owner).

- 2026-12-07: the commission statement's default month moved to Tunis time
  although `server-zone-calendar.spec.ts` kept it "waiting on an owner decision"
  as money. Read first: the window drives only the month's figures (sales,
  commission, received, recent settlements); the balance owed (`commissionDue`,
  collecting, waiting) is the stored per-shop balance and does not read it. So
  the change moves at most the first hour of the 1st into the right month of the
  report and changes no amount owed. The allowance is gone; reverting is one
  line.

- 2026-12-07: `FULFILLED_ORDER_STATUSES` and `OPEN_ORDER_STATUSES` moved from
  the backend's `orders/constants` to `packages/shared`, because
  `cancelReservation` (offers) needs the open set and lint forbids offers to
  import orders. `REVIEWABLE_ORDER_STATUSES` is now the fulfilled set itself
  (its spec already pinned them equal); `order-status-sets.spec.ts` in shared
  pins all of them and that open, fulfilled and ended split every status.

- 2026-12-07: an owner with a Pro shop and a Standard one is refused on a Pro
  page that names no shop (it would read both) and let in by naming the Pro one.
  Rejected: letting them in on any Pro shop and filtering the figures route by
  route (five scope paths to keep in step, and a missed one shows Standard
  figures). A trial never included Pro (no tier); a tier left on a trial, a
  suspended or an ended period no longer counts. Organization billing (Wave 4)
  may change who pays per shop; this rule then follows it.

## Open questions

- Non-blocking: the app manifests still hold 161 caret ranges (backend 82,
  mobile 50, web 21, shared 8); the lockfile pins what installs. Pinning them
  all exactly is a lockfile-wide change and more Dependabot pull requests.
  Owner: pin all, or pin new dependencies only (today's practice)?
- Answered (owner, 2026-12-11): the five accepted Dependabot alerts (#341, #339,
  #337, #336, #310) are dismissed on GitHub as "tolerable risk" with a link to
  the 2026-12-07 history entry, with the css-what and mongodb alerts accepted on
  2026-12-09 and 2026-12-11 (PR #228): an open alert with no possible update
  fails a Dependabot job, which held the #227 deploy.

- Non-blocking, moved from `open-work-2026-11-12.md` on 2026-12-11 (re-read in
  the code at `883acafb`):
  - The expiry cron (`updateExpiredOffers`) and a store suspension
    (`deactivateEstablishmentOffers`, `offers.service.ts:5681`) do not
    invalidate the cached featured and urgent lists, so an expired or suspended
    card stays until the TTL (120 s featured, 60 s urgent). Invalidate, or
    accept the TTL?
  - The Header logos are `loading='eager'` (`Header.tsx:547`, `:557`), so React
    19.2 sends a preload link for them on every page. Mark them lazy, or accept
    it.
  - The web `minPassedTests` ratchet is 2,435 (`apps/web/jest.config.js:62`)
    while the web suite passes 7,657; raise it.

- Asked per feature when it starts (partial refunds in sales statistics;
  ClicToPay stored-card confirmation and tax numbers; social proof criteria,
  editor and sticker budget).
