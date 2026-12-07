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
- [ ] Tick every item the audits found DONE, citing the evidence in a dated
      line.
- [ ] Retire every OBSOLETE item and spec with its reason
      (`cloud-run-memorystore-migration` items, GitLab, Konnect, the hand-run
      backfill, `staging-environment`).
- [ ] `docs/owner-checklist.md`: every NEEDS OWNER step, grouped by tool; each
      spec item links to it and is closed.
- [ ] Delete the stale documents nothing links to
      (`ADMIN-EVENTS-IMPLEMENTATION-SUMMARY.md`,
      `OFFERDETAILS-REDESIGN-SUMMARY.md`, `md-file/EVENT-PUBLISHERS-STATUS.md`),
      after a grep for their names.

### Wave 2 - small code fixes (S)

- [ ] Delete the middleware files nothing imports (query-performance, security,
      sanitization), after proving no import and no registration.
- [ ] `docker-compose.yml`: the Redis password from `${REDIS_PASSWORD}`, not a
      literal.
- [ ] Comments that say the opposite of the code: "no locale conditional"
      (`tailwind.config.ts`, `web.md`, `layout.tsx`), `user.controller.ts`
      current password.
- [ ] CSP reports: critical violations to Sentry, the storage TODO removed.
- [ ] Merchant commission statement: default month in Tunis time.
- [ ] Urgent offers: `hoursUntilExpiry` bounded before it enters the cache key.
- [ ] Web and shared get a `test:unit`, so pre-push runs their tests.
- [ ] Pin the caret ranges (`bull`, `google-auth-library`,
      `@react-native-google-signin/google-signin`).
- [ ] The 8 Dependabot alerts (glob, minimatch, fast-xml-parser, terser):
      overrides inside the current major, per `.claude/rules/dependencies.md`.
- [ ] Document fixes: auth.md, offer.md, reviews.md, post-closure-todo.md.

### Wave 3 - bugs and missing behaviour (M)

- [ ] Admin cancel-reservation never frees bags that customers' orders hold.
- [ ] `ProSubscriptionGuard`: the shop the request is about, and the plan's
      status and expiry, not only the tier.
- [ ] Query-parameter sanitization that holds under Express 5
      (`query-parameter-sanitization.md`).
- [ ] Privacy opt-outs applied: analytics, marketing, location history.
- [ ] Account emails: password changed, locked, deletion requested, restored,
      welcome; en / fr / ar.
- [ ] The remaining items the audits list as NOT DONE (web-performance finding
      20, axe checks, route pipes, organization-billing read-only pieces,
      R-MOB-1 verification-link sign-in), each checked and finished or asked.

### Wave 4 - features (one spec each, own sessions)

- [ ] Merchant social proof (`merchant-impact-social-proof.md`).
- [ ] Historical sales analytics (`historical-sales-analytics.md`).
- [ ] Organization billing (`organization-billing.md`).

## Decisions

- 2026-12-07: inventory by two read-only audits against the code, not by the
  specs' own claims; their tables are kept beside this spec as evidence.

## Open questions

- Asked per feature when it starts (partial refunds in sales statistics;
  ClicToPay stored-card confirmation and tax numbers; social proof criteria,
  editor and sticker budget).
