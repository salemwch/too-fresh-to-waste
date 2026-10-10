# Snyk Code - Risk Acceptances and False-Positive Audit

**Scope:** the 14 High and 3 Medium Snyk Code findings open as of 2026-09-10.
**Owner:** repository maintainer. **Review trigger:** before any change to the
production security baseline, and whenever a listed file is modified.

Findings are **not** suppressed. No `.snyk` policy file exists, no Snyk rule has
been weakened, and no finding is excluded from scanning. The Snyk report still
shows all 17. This document records why each is not a defect, so a future reader
reaches the same conclusion without repeating the investigation.

Two categories follow: **accepted development-only risks** (section 1) and
**verified false positives** (section 2).

---

## 1. Accepted development-only risks

Three findings involve real string literals that resemble credentials. They are
accepted rather than dismissed, because the reasoning depends on runtime guards
rather than on the values being self-evidently inert.

### 1.1 `apps/mobile/src/dev/devSession.ts:119` and `:121`

`javascript/HardcodedNonCryptoSecret` (CWE-547), High.

```
DEV_ACCESS_TOKEN  = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJkZXYtZml4dHVyZSJ9.not-a-real-signature'
DEV_REFRESH_TOKEN = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJkZXYtZml4dHVyZS1yZWZyZXNoIn0.not-a-real-signature'
```

**Why non-production.** They seed an authenticated session against a local mock
API so UI work does not require a live backend.

**Why the values are not usable credentials.** The header decodes to
`{"alg":"none"}` and the signature segment is the literal string
`not-a-real-signature`. No server that verifies signatures accepts either token,
including this project's own backend, which requires HS256 with a secret that
`env.validation.ts` now denylists development literals from.

**Guards preventing production use.**
`devSessionBlockedReason(isDev, flag, apiUrl)` returns a non-null reason unless
all three hold:

1. `__DEV__` is true - false in every release build
2. an explicit opt-in environment flag equals exactly `"true"`
3. `API_BASE_URL` points at localhost - a production or LAN URL is refused

**Evidence.** `apps/mobile/src/dev/__tests__/devSession.test.ts` exercises all
three gates including the negative cases: `'not a development build'`, a
production API URL, and the `https://localhost.attacker.test/api/v1`
hostname-confusion case. The same file asserts at lines 141-146 that the app
entry point loads this module through
`if (__DEV__) { require('./src/dev/devSession') }` and **not** a top-level
`import`, which is what lets Metro eliminate it from a release bundle. That
assertion is the load-bearing one: without it the module would be bundled even
though its code paths are unreachable.

### 1.2 `apps/mobile/tools/dev-mock-api/server.mjs:400`

`javascript/HardcodedNonCryptoSecret` (CWE-547), High.

```
ok({ accessToken: 'dev-access-token', refreshToken: 'dev-refresh-token' })
```

**Why non-production.** A local mock HTTP server under `tools/`, started by hand
during UI development. It is not imported by application source, so Metro never
reaches it and it cannot enter any bundle.

**Why the values are not usable credentials.** They are the literal strings
`dev-access-token` and `dev-refresh-token`, returned by a server the developer
started on their own machine. They are not JWTs and carry no signature.

**Guards preventing production use.** The file is not referenced from
`apps/mobile/src/**`. Reaching it requires starting it deliberately and pointing
the app at localhost, which is itself gated by the `devSessionBlockedReason`
localhost check above.

**Evidence.** `git grep dev-mock-api -- apps/mobile/src` returns nothing, and
the literal `dev-access-token` is absent from the R8-minified release JS bundle
(see 1.3 for the method).

### 1.3 `apps/mobile/tools/dev-mock-api/server.mjs:760`

`javascript/HttpToHttps` (CWE-319), Medium.

```
const server = createServer((req, res) => { ... })
```

Snyk reports that `node:http.createServer` transmits in cleartext. That is
accurate: this server speaks plain HTTP.

**Why non-production.** It is the same local mock server as 1.2. It binds
localhost, is started by hand, and exists so UI work can proceed without a
backend. It is not part of the app, not part of the API, and not deployed.

**Why the exposure is bounded.** Traffic never leaves the developer's machine,
and the data carried is fixture data the file itself defines. Terminating TLS on
a localhost mock would add a certificate-trust problem to every developer's
setup and protect nothing.

**Guards preventing production use.** The mobile client refuses a non-localhost
API URL through `devSessionBlockedReason`, so pointing a build at this server
over a network is blocked on the client side as well.

### Shipped-artifact evidence for section 1

All three acceptances were checked against the **R8-minified release build**
(`assembleDevRelease`), not the debug build, using a positive control to prove
the search method works:

| String                                       | Release JS bundle |
| -------------------------------------------- | ----------------- |
| `toofreshtowaste` (control, must be present) | **PRESENT**       |
| `not-a-real-signature` (1.1 fixture)         | absent            |
| `devSessionBlockedReason` (1.1 guard itself) | absent            |
| `dev-access-token` (1.2 fixture)             | absent            |

The guard predicate's own name being absent shows the entire module is
eliminated from the release bundle, which is stronger than the unit tests alone:
the code is not merely unreachable, it is not shipped.

---

## 2. Verified false positives

### 2.1 NoSQL Injection - `javascript/NoSqli` (CWE-943), 4 High

| File                                                                       | Line |
| -------------------------------------------------------------------------- | ---- |
| `apps/food-waste-backend/scripts/migrations/fix-wrongly-expired-orders.ts` | 150  |
| `apps/food-waste-backend/scripts/migrations/fix-wrongly-expired-orders.ts` | 160  |
| `apps/food-waste-backend/src/seeds/create-admin-direct.ts`                 | 48   |
| `apps/food-waste-backend/src/seeds/reset-admin-password.ts`                | 52   |

**These are manually executed maintenance and seed scripts.** None is registered
in `package.json` scripts. Each documents its own invocation in a header comment
and is run by an operator with `node` or `npx ts-node`. They are not routes, not
jobs, and not reachable from the running API.

**Inputs originate from environment configuration or database-returned values.**
Every input is read from `process.env`: `DATABASE_URL`, `ADMIN_EMAIL`,
`NEW_ADMIN_PASSWORD`. There is no HTTP request, no request body, no query
string, and no `process.argv` parsing anywhere in these files.

**There is no attacker-controlled source.** Snyk's SARIF `codeFlows` show step 0
of all four traces as `new MongoClient(...)`. The analyser classifies the
database connection itself as a remote source, so every value read back out of
Mongo is marked tainted. The "unsanitized input" in the report is the driver's
own return value.

**The update filters use `ObjectId` values returned by the driver.** Each sink
is `updateOne({ _id: <doc>._id }, ...)` where `<doc>` came from a `find()` or
`findOne()` on the same collection moments earlier. `_id` is a BSON `ObjectId`
instance, not a string, so it cannot carry a query operator: the `$`-prefixed
keys that make NoSQL injection possible require an attacker-supplied object or
string reaching the filter, and neither exists on these paths.

**Exploiting them would already require privileged database access.** To
influence the `_id` reaching `updateOne`, an attacker must first write to the
collection the script reads. Anyone able to do that can modify the documents
directly and has no reason to route through a maintenance script an operator
runs by hand.

**Reproduction.** The finding was reproduced in a nine-line standalone file
containing no user input at all, confirming the rule fires on a database-sourced
`_id` alone rather than on anything specific to this codebase.

### 2.2 Remaining false positives

| File:line                        | Rule                     | What is actually there                                                                                                                                                                                        |
| -------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.controller.ts:277`, `:467` | HardcodedNonCryptoSecret | Swagger `@ApiResponse` examples. Now the placeholders `<jwt-access-token>` / `<jwt-refresh-token>`; the rule still fires because it keys on the property name `accessToken`, which is the public API contract |
| `cookie-security.util.ts:20`     | HardcodedNonCryptoSecret | Cookie **names** (`__Host-access_token`), RFC 6265bis prefixes                                                                                                                                                |
| `cookie-security.util.ts:199`    | HardcodedNonCryptoSecret | The `getSecurityConfig` diagnostics block. Not a secret - but it did carry a genuine defect, a stale `'365 days'` literal, fixed separately. The values are now read from configuration                       |
| `BiometricAuth.ts:90`            | HardcodedNonCryptoSecret | A Keychain **key name**, `biometric_auth_verification`                                                                                                                                                        |
| `SecureStorage.ts:18`            | HardcodedNonCryptoSecret | Storage **key names** such as `auth_access_token`                                                                                                                                                             |
| `spacing-snapshot.mjs:154`       | HardcodedNonCryptoSecret | A Tailwind spacing-token regex                                                                                                                                                                                |
| `user.controller.ts:74`, `:85`   | NoHardcodedPasswords     | OpenAPI `@ApiBody` request examples rendered into Swagger UI                                                                                                                                                  |

**Correction (2026-09-10).** An earlier revision listed
`dev-mock-api/server.mjs:760` here as a false positive, described as a
`new URL()` parsing base. That was a misreading. Snyk's message is
_"node:http.createServer uses HTTP which is an insecure protocol"_ — it flags
the plain-HTTP server, and the report is correct. It has been moved to section
1.3 as an accepted development-only risk. Recording the error rather than
editing it away: a triage that quietly reclassifies its own mistakes is not
auditable.

---

## Update 2026-10-10 - three findings re-worked

**`auth.controller.ts:843` HttpOnly explicitly disabled - closed, not
accepted.** The CSRF cookie was `httpOnly: false` on the stated ground that "JS
must read it". Nothing does: no web or mobile code reads the cookie or calls
`/auth/csrf-token`, and that endpoint already returns the token in its body.
That is OWASP's signed double-submit, which works with an HttpOnly cookie, so
the cookie is now HttpOnly and takes the `__Host-` prefix in production like the
session cookies. Snyk no longer reports it.

**`fix-wrongly-expired-orders` - still a false positive, but the script had real
defects.** It is now a typed `.ts` migration, dry-run by default. What changed
and why, none of which was the Snyk finding itself:

- **Wrong selector.** It restored every `expired` + `paymentStatus: 'paid'`
  order to `picked_up`. Konnect orders are paid at checkout, so a paid order
  that genuinely expired unclaimed would have been marked collected, and a
  delivery order set to a status that never occurs in delivery mode. It now
  requires `pickupDetails.actualPickupTime`, which `confirmPickup` wrote
  throughout the bug window, and excludes `deliveryMode: 'delivery'`.
- **No validation of DB-read values.** A malformed item (`quantity: -100`, a
  string, a missing `offerId`) reached `$inc` directly. Every value is now
  type-checked, and an order with any bad item is skipped whole.
- **Partial writes and double runs.** Each order is one transaction, conditional
  on the order still being expired, so a crash rolls back and a concurrent rerun
  cannot add inventory back twice.

Covered by `test/migrations/fix-wrongly-expired-orders.spec.ts` (29 unit) and
`.integration.spec.ts` (9, real replica set; mutation-checked - reverting the
selector or dropping the session fails 4 of them).

Snyk still flags both `updateOne` calls, and every integration-test call site
that hands a `MongoClient` to the migration. Tested on 2026-10-10: neither
re-wrapping the id in `ObjectId.createFromHexString` nor an inline
`// deepcode ignore NoSqli: <reason>` comment changes the CLI result. Platform
ignores remain the only suppression mechanism.

**`.snyk` now excludes `dist/`, `.next/` and `coverage/`.** These are gitignored
build output; scanning them reported each source finding a second time against
stale compiled code. No source file is excluded. Note that the CLI reads `.snyk`
from the scanned folder only, so `snyk code test apps/food-waste-backend` does
not see the root file; the IDE (workspace root) does.

### Open - not fixed here

- **`CsrfGuard` is not registered anywhere.** The class, its HMAC validation and
  `/auth/csrf-token` exist, but no module provides the guard and no client sends
  `x-csrf-token`. Cookie-authenticated web requests are protected only by
  `SameSite=Lax` and the CORS allowlist. That stops cross-site form posts, but
  not requests from a same-site subdomain. Mobile is unaffected: it sends
  `Authorization: Bearer`, which a browser never attaches on its own.
- **ioredis `SNYK-JS-IOREDIS-19963957`** (RESP parser recursion), fixed only in
  6.0.0, a major. Exploiting it requires a malicious or compromised Redis
  server, which is our own infrastructure.
- **zod `SNYK-JS-ZOD-20510278`**, every version, no fix. The backend never
  parses request input with zod (class-validator does that), and Nest's default
  100 KB JSON body limit caps array size.
- **deepmerge `SNYK-JS-DEEPMERGE-19964053`**, no fix. Only path:
  `@foodwaste/email-templates > @react-email/render > html-to-text > deepmerge`,
  merging option objects written in our code, not request data.
  `@react-email/render` 2.1.0 still depends on `html-to-text`.

### Correction (2026-10-10, later the same day)

The "wrong selector" bullet above overstated it. **The old selector was correct
when it was written.** On 2026-05-04 (`8e0f2df5`) payments were cash only, and
`paymentStatus` became `PAID` only at pickup-code confirmation, as the script's
own header says, so `expired` + `paid` did mean a corrupted pickup. It became
unsafe only for runs after two later changes: delivery statuses (`68584120`,
2026-05-13) and Konnect order payments (`1972857c`, 2026-07-16). Whether it
caused damage depends on whether and when it ran, which nothing in the
repository records: no migration log, no CI or `render.yaml` reference.

Found while checking that:

- **A second copy of the old script is still in the tree:**
  `src/seeds/fix-wrongly-expired-orders.ts`, added in the same commit with the
  same `expired` + `paid` selector. Run today, it would mark unclaimed Konnect
  orders as picked up. Not removed here. _Removed later the same day: nothing
  imported or ran it, and being under `src/` it was compiled into the shipped
  image._
- **Forensic marker.** The expiry cron has set `expiredAt` since the initial
  commit, `EXPIRED` has always been terminal (`[OrderStatus.EXPIRED]: []`), and
  neither old script unset `expiredAt`. So `status: 'picked_up'` with an
  `expiredAt` date cannot come from the application, only from a direct database
  write such as one of these scripts. The `.ts` copy (Mongoose
  `findByIdAndUpdate`, `timestamps: true`) moved `updatedAt` to the run time.
  The `.js` copy (raw driver, `$set: { status }` only) did not, so a run of it
  leaves no `updatedAt` cluster at all.
- **Delivered orders could be expired too.** From 2026-05-13 until `1972857c`
  (2026-07-16) the cron's exclusion list had no `DELIVERED`, so a delivered
  order past `expiresAt` could be overwritten to `EXPIRED`. The new migration
  excludes delivery orders, so it does not repair these.
- **`picked_up` without `actualPickupTime` is not by itself damage.** Until
  `c44a0417` (2026-09-25), `PATCH /orders/:id/status` had no `@Roles` and only
  restricted merchants, so `findByIdAndUpdate` could set `picked_up` with no
  pickup timestamp.

---

## Deliberately not done

- **No `.snyk` policy file.** Snyk Code ignores are not supported there.
  `snyk ignore --help` states: _"Ignoring issues or vulnerabilities using the
  .snyk file is not supported for Snyk Code"_. The only local alternative,
  `exclude:`, removes whole files from scanning, which would hide future real
  findings in security-sensitive scripts.
- **No rule weakening.** No Snyk or Semgrep rule was relaxed to make the report
  green.
- **No global suppression.** Per-finding ignores in the Snyk platform UI remain
  an option, documented but deliberately not applied, so the decision stays
  explicit and reviewable.
