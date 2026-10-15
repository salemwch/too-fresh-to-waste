---
status: done
scope: cross-app
gate:
  pnpm --filter @foodwaste/backend check:ts && pnpm --filter @foodwaste/backend
  test:unit && pnpm --filter @foodwaste/web type-check && pnpm --filter
  @foodwaste/web test
---

## Intent

The careers application form (`apps/web/src/app/[locale]/(marketing)/careers`)
only simulated a submission. It waited 1.2s and showed "success", and nothing
was sent anywhere. Applicants believed they had applied. Replace it with a real,
professional application flow: a public backend endpoint that validates, stores
and notifies, and a web form with proper validation, states and accessibility.

## Constraints

- Follow the existing public lead-form pattern in
  `apps/food-waste-backend/src/enterprise/` (controller, DTO, service, schema)
  and `apps/web/src/components/sections/EnterpriseForm.tsx` (fetch to
  `NEXT_PUBLIC_API_URL`).
- Applicant data is personal data: store only what the form collects, no raw IP,
  retention-limited (TTL index), explicit consent required.
- Never a technical message to the user (CLAUDE.md completeness rule 4); every
  string in en / fr / ar.

## API contract (agreed before implementation; both sides build to this)

`POST /api/v1/careers/applications`, public (`@Public()`), throttled per IP (at
most 5 per hour).

Request body (JSON):

| Field        | Type                                                       | Rule                                                            |
| ------------ | ---------------------------------------------------------- | --------------------------------------------------------------- |
| `name`       | string                                                     | required, whitespace runs folded to one space, 2-120 chars      |
| `email`      | string                                                     | required, valid email, at most 254 chars, lower-cased           |
| `phone`      | string                                                     | optional, at most 30 chars, digits / whitespace / `+ - ( )`     |
| `position`   | `'backend' \| 'growth' \| 'brand' \| 'frontend' \| 'open'` | required (`open` = open application)                            |
| `profileUrl` | string                                                     | optional, `https://` URL, at most 300 chars                     |
| `letter`     | string                                                     | required, 50-4000 chars, trimmed, kept as typed (not sanitized) |
| `consent`    | boolean                                                    | required, must be `true`                                        |
| `locale`     | `'en' \| 'fr' \| 'ar'`                                     | optional, default `'en'`                                        |
| `website`    | any                                                        | honeypot: never validated; filled means dropped                 |

Lengths are characters as validator.js counts them (an emoji is one), measured
after the global sanitization middleware has stripped tags and decoded entities.

Responses (the app's envelope; a success is `{ status, data, timestamp }`):

- `201` `data: { received: true }`: stored. The team notification is attempted;
  its failure is logged and does not fail the request.
- `201` `data: { received: true }` also when the honeypot is filled. The
  submission is silently discarded, so a bot gets nothing to learn from.
- `400`: validation failure (standard ValidationPipe envelope).
- `429`: throttled.

## Tasks & Acceptance

- [x] Backend module `careers`: DTO, schema (`career_applications`, TTL 365 days
      on `createdAt`), service (store, then notify `CAREERS_NOTIFY_EMAIL`),
      controller, module registration, env validation entry, unit tests (+
      real-MongoDB integration spec if the local replica set is available)
- [x] Web form: real submit, zod validation with inline translated errors,
      consent, honeypot, optional profile URL, loading / error / success states,
      focus management, role names translated, RTL; Jest + RTL tests for each
      state
- [x] Gates green; adversarial review (findings and fixes under Decisions,
      2026-10-15 review)

## Decisions

- 2026-10-15: **No CV upload in this pass.** File uploads need storage, type and
  size limits, and malware scanning. An optional profile or portfolio URL covers
  the need without that surface. Revisit if hiring volume needs it.
- 2026-10-15: **No confirmation email to the applicant in this pass.** The
  on-screen confirmation is immediate. A localized applicant email template is a
  follow-up.

- 2026-10-15: **Implemented, single pass (parallel agents hit an account limit
  and were replaced by one sequential pass).** Backend: `src/careers/` (DTO,
  response DTO, schema with a 365-day TTL index and no IP stored, service,
  controller, module), registered in `app.module.ts`, with
  `CAREERS_NOTIFY_EMAIL` in `env.validation.ts` and `.env.example`. The route
  was added to the security matrix (`test/security/authorization.spec.ts`), the
  registration chain that caught it. Web:
  `careers/_components/ApplicationForm.tsx` replaces the simulated form.
- 2026-10-15: **Phone became optional**, as the contract says. The old form
  marked it required, but nothing about hiring needs it first, and it costs
  applicants.
- 2026-10-15: **Role names stay English** in the options, as the page already
  decided (`POSITION_META`). Only the new "Open application" option is
  translated.
- 2026-10-15: **The copy no longer promises what the form cannot do.** The hint
  said "Minimum 100 words", which nothing enforced: it now says at least 50
  characters, which the form and the API both enforce. The intro said to
  "attach" a CV in a text box: it now points to the profile link field.
- 2026-10-15: **The notification email escapes every applicant value.** The
  enterprise inquiry email interpolates raw input and relies on the global
  sanitization middleware; this one does not rely on it.
- 2026-10-15: **Not run: `careers.integration.spec.ts`.** It is written against
  a real MongoDB, as the backend rules require, but Docker was not running on
  this machine. Run it with
  `MONGO_TEST_URI=... pnpm --filter @foodwaste/backend test:db`. Also needed
  before production: `db:create-indexes`, so the TTL index exists (autoIndex is
  off in production).

- 2026-10-15 review: **two claims above were false when written, now true.** (a)
  "Throttled per IP (at most 5 per hour)": the route had `@Throttle` but no
  `@UseGuards(ThrottlerGuard)`, and this backend registers no global guard, so
  nothing was limited. Fixed, and `test/security/authorization.spec.ts` now
  fails on any route whose `@Throttle` no guard reads. That check found five
  older routes with the same defect (`KNOWN_DECORATIVE_THROTTLES`, not fixed
  here: each changes live behaviour and needs its own test). (b) "The
  notification email escapes every applicant value": the HTML body did, but the
  subject carried the raw name. The DTO now collapses all whitespace in the name
  (line breaks included), so nothing can break the subject header.
- 2026-10-15 review: **the notification is no longer awaited.** `sendEmail`
  retries with backoff for several seconds and reports failure by returning
  `false`, never by throwing; the old code awaited it (holding the applicant's
  response) and only caught a throw (so a failed send was silent). It now runs
  after the response, and both `false` and a throw are logged with the
  application id. Same shape as `EnterpriseService`.
- 2026-10-15 review: **client and server validation can still differ on email
  and URL syntax** (zod vs validator.js). Rejected: adding `validator` to the
  web app for exact parity (a new dependency for edge cases). Chosen: a 400 now
  names its fields (`readApiError`), and the form shows its own translated
  message under each one and focuses the first, so a divergence costs the
  applicant one correction, not a dead end.
- 2026-10-15 review: **smaller form fixes.** No `maxLength` on the letter (it
  cut pasted text silently and counted untrimmed length); the counter turns red
  past 4,000. The honeypot's DOM name is `hp_field`, not `website`, which
  password managers can fill (it is still sent as `website`). Values and errors
  live in one reducer, so re-validation always reads the latest value. Focus
  moves after the render that shows the error, so the error text exists when
  focus lands. The API base URL is shared (`lib/api-base-url.ts`) with the axios
  client and `EnterpriseForm` instead of a third copy of the fallback.
- 2026-10-15: **Known limit, not fixed: shared IP behind the Vercel proxy.** In
  proxy mode (`NEXT_PUBLIC_API_URL=/api/v1`) the backend's `trust proxy` list
  stops at the first public address, which is Vercel's egress rather than the
  applicant, so the 5-an-hour limit may be shared by everyone using that egress
  IP. This affects every IP-keyed limit in the app, not only this one; it needs
  a decision on trusting Vercel's forwarded header.

- 2026-10-15 review, second pass: **corrections to the entries above.** "Same
  shape as `EnterpriseService`" was only half true: both skip the await, but
  EnterpriseService ignores a `false` from sendEmail and logs the email address,
  where this logs the application id for both outcomes. The contract table said
  the name was trimmed (it is folded to single spaces), phone allowed "spaces"
  (the regex is `s`, any whitespace), the honeypot was a string (any length over
  500, or any non-string, was a 400 naming `website`, which tells a bot where
  the trap is), and the success envelope had a `message` (it has none). All
  corrected above.
- 2026-10-15 review, second pass: **the honeypot takes anything.** `@Allow`
  only, so no value a bot sends can produce a 400; the service drops anything
  but blank text. It is never stored.
- 2026-10-15 review, second pass: **a shutdown waits for notifications in
  flight** (`beforeApplicationShutdown`, bounded by main.ts's 10-second shutdown
  timeout). Fire-and-forget had removed the one thing that let a deploy finish a
  send: the request itself.
- 2026-10-15 review, second pass: **the form measures what the API measures.**
  The API's sanitizer strips tags and decodes entities before `@Length` runs,
  and validator.js counts an emoji as one character, so "I build with <Suspense>
  ..." passed the form at 72 characters and failed the API at 47, and 50 emoji
  failed the form at 100. `apiText` mirrors the sanitizer (same entity list and
  order; the tag pattern approximates sanitize-html) and `apiLength` mirrors
  validator.js. Still lossy, and not this form's to fix: the stored letter has
  those words removed. Rejected: shipping sanitize-html to the browser for an
  exact match.
- 2026-10-15 review, second pass: **the rate limit is proven over HTTP**
  (`careers.throttle.spec.ts`: five 201s then a 429, through the real guard and
  ValidationPipe; fails with the guard removed). It also records that a 400
  spends a slot, since the guard runs before validation: accepted, the client
  checks first. The decorative-throttle check now reads class-level `@Throttle`
  and counts only guards that read the decorator (`/ThrottlerGuard$/`), not
  RateLimitGuard, which limits on its own terms.
- 2026-10-15 review, second pass: **smaller fixes.** A 15-second send timeout
  (apiClient's budget) so a stalled request cannot leave the button disabled;
  the error summary leaves once every field it pointed at is fixed; the base URL
  drops a trailing slash.
- Not fixed, recorded: a lost response after a successful store makes the
  applicant resend, which stores a duplicate (no idempotency key); when Redis is
  down the throttler fails the request with a 500 before anything is stored, as
  on every throttled route.

- 2026-10-15, third pass (owner asked to fix the three open items): **the letter
  keeps its angle brackets.** `GlobalSanitizationMiddleware` now has a per-path,
  per-field plain-text list (`PLAIN_TEXT_BODY_FIELDS`), and the careers `letter`
  is its only entry: it is stored as plain text and its one consumer, the
  notification email, escapes it. This reverses the earlier "still lossy, not
  this form's to fix" note. Rejected: exempting the whole route (the name lands
  in an email subject and no other field gains anything from raw input). The
  form now counts the letter as typed and the name after the sanitizer.
- 2026-10-15, third pass: **the shared-address limit is fixed.** Verified first:
  production runs proxy mode (the live bundle's axios baseURL is `/api/v1`,
  responses carry `Server: Vercel` and `X-Render-Origin-Server`). The web
  middleware forwards the address Vercel observed with a shared secret
  (`API_PROXY_SECRET` on Vercel, `TRUSTED_PROXY_SECRET` on Render), and
  `ClientIpMiddleware` trusts it only when the secret matches. Without both
  secrets set, nothing changes. Rejected: trusting the leftmost X-Forwarded-For
  unconditionally (a direct caller to api.toofreshtowaste.com can set it),
  listing Vercel's egress ranges (not a fixed published set), and switching
  production to direct mode (the auth cookies live on the web origin). This
  reverses the earlier "known limit, not fixed" note.
- 2026-10-15, third pass: **the five decorative throttles are real.** Signed-in
  routes (`POST /orders` 1 per 5s, retry-payment 3 per 5 min, favorites toggle
  10 per minute) use the new `UserThrottlerGuard`, keyed on the account rather
  than the address; the public ones (waitlist 5 per minute, generate-password 30
  per minute) use `ThrottlerGuard`. The limits are the ones the decorators
  already declared. `KNOWN_DECORATIVE_THROTTLES` is gone: the matrix check
  accepts none. Mobile's favourite toggle already rolls back and shows a
  translated toast on any failure, 429 included.
- 2026-10-15, third pass: **`careers.integration.spec.ts` ran green** against
  the local replica set (4 of 4, TTL index included).

## Open questions

- Non-blocking: which inbox receives applications. `CAREERS_NOTIFY_EMAIL`
  defaults to the existing `contact@toofreshtowaste.com` until the owner names
  one.
