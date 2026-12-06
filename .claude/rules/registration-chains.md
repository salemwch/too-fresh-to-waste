# Registration Chains

Almost nothing in this repo is one edit. A thing is **declared** in one file and
**resolved** in another, and the two halves are not checked against each other
by the compiler.

Add only the first half and everything looks fine: `tsc` passes, the build
succeeds, the test suite is green. The defect surfaces later, in a browser, in a
locale you do not read, on a page you were not working on.

> `MISSING_MESSAGE: dashboard.nav.commission (en)`
>
> Shipped with the admin commission page. The nav entry was added; the label in
> the three locale files was not. Nothing failed until someone opened an
> unrelated admin tab a week later.

---

## The rule

**When you add anything, ask: what resolves this?** Then add that too, in the
same commit.

And when you find a chain that nothing checks: **write the check, do not write a
reminder.** A rule in this file is something I can forget. A test is not.

---

## Known chains

Each row is a thing you might add, everything that must move with it, and the
command that proves it.

| You add                                                | Must also change                                                                                      | Proof                                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Sidebar nav item                                       | `titleKey` label in `en` / `fr` / `ar`, and the route must exist                                      | `registration-chains.test.ts`                                                                             |
| A page in a route group                                | The group layout's `*_NAMESPACES` array                                                               | `registration-chains.test.ts`, `.claude/rules/web.md` §11                                                 |
| A (marketing) page or a client `useTranslations` there | Its `MARKETING_ROUTE_NAMESPACES` entry + `<ClientMessages>` wrapper                                   | `marketing-messages.test.tsx` (walks the client imports)                                                  |
| An i18n key                                            | All three locale files, same commit                                                                   | web `registration-chains.test.ts`; mobile `localeParity`                                                  |
| A key used in code (`t('a.b')`)                        | That key in en / fr / ar, as a string                                                                 | web `used-keys`; mobile `usedKeys` (en) + `localeParity`                                                  |
| A public marketing route                               | Sitemap entry + an internal link                                                                      | `__tests__/seo/sitemap-routes.test.ts`                                                                    |
| A NestJS service                                       | Module `providers`, `exports`, and `services/index.ts`                                                | `check:ts`                                                                                                |
| A NestJS controller                                    | Module `controllers` and `controllers/index.ts`                                                       | `check:ts`                                                                                                |
| A constructor dependency                               | **Every** `TestingModule` that builds that class                                                      | `pnpm --filter @foodwaste/backend test`                                                                   |
| A Mongoose schema field                                | Every aggregation that reads the old shape                                                            | `test:db`                                                                                                 |
| A schema index                                         | `verify:indexes:strict`, then `db:create-indexes`                                                     | `verify:indexes:strict`                                                                                   |
| A backend response type                                | The mirrored type in `apps/web/src/types/`                                                            | nothing - see below                                                                                       |
| A route response shape (envelope and `data`)           | `@ApiResponse({ type })`, `openapi.json` regenerated, `assertFetchContract` in its spec               | `test/helpers/api-contract.ts` via `test:db`; ADR 0001                                                    |
| A UI file with spacing                                 | Regenerate the spacing baseline                                                                       | `check:design`                                                                                            |
| A `package.json` edit                                  | `pnpm fix:lockfile`, same commit                                                                      | `check:lockfile`                                                                                          |
| A route or query id                                    | `@ObjectIdParam` / `@ObjectIdQuery`, or a `nosemgrep` saying why                                      | Semgrep `wfa-route-id-must-be-validated` (CI gate)                                                        |
| An error code                                          | `en.ts`, then `fr.ts` / `ar.ts` (typed `Record<ErrorCode, …>`)                                        | `check:ts`                                                                                                |
| An error code a client maps to its own copy            | Its `packages/shared` list; each app's `Record` over that list                                        | backend `shared-error-codes.spec.ts`; app `type-check`                                                    |
| A feature flag                                         | `app-config/feature-flags.ts`, and every server path it gates                                         | that path's spec (e.g. `create-order-online-payment-flag`)                                                |
| A kill switch (`KillSwitch`, on unless `"false"`)      | Its server refusal (403, a `FEATURE_SWITCH_ERROR_CODES` code), `FeaturesResponseDto`, each app's hide | `kill-switch-sites.spec.ts`, `kill-switches.spec.ts`; mobile `useFeatureFlags.test`                       |
| A place that creates a user                            | Listed in `kill-switch-sites.spec.ts` as public (with its sign-up gate) or internal                   | `kill-switch-sites.spec.ts` (fails on an unlisted creation call)                                          |
| A frequent `@Cron`                                     | A slot in `common/constants/cron-schedule.constant.ts`                                                | `cron-schedule.spec.ts`                                                                                   |
| A `sr-left` / `sr-right`                               | `overflow-x-clip` on the section that uses it                                                         | `scroll-reveal-clip.test.tsx` (+ `no-horizontal-overflow`)                                                |
| A free-text search                                     | Backend `addWordsSearch` / `wordsMatch`; clients `matchesSearch`                                      | `search-registration.spec.ts` (backend only)                                                              |
| An `@ApiProperty` on a union, array or map             | An explicit `type:` (or `additionalProperties` for a map)                                             | `common/dto/__tests__/api-property-types.spec.ts`                                                         |
| A custom URL scheme (mobile `linking.ts` `prefixes`)   | Manifest + `Info.plist`; shared `MOBILE_APP_SCHEME` if it changes                                     | mobile `linking.test.ts`; backend `payments/__tests__/mobile-app-scheme.spec.ts`                          |
| An app or signing key in web `assetlinks.json`         | Production package + release keys only; edit `TRUSTED_KEYS` with the reason                           | mobile `navigation/__tests__/appLinksTrust.test.ts`                                                       |
| A points reason code (`PointReasonCode`)               | Mobile `REASON_LABELS` entry, its keys in en / fr / ar                                                | mobile `type-check`; `RecentActivityList.test.tsx`                                                        |
| A mobile `fontFamily` naming a bundled font            | The `.ttf` of that exact name in `android/app/src/main/assets/fonts`                                  | `tokens/__tests__/typographyFaces.test.ts` (faces named in `typography.ts`)                               |
| An iOS location-accuracy purpose key or accuracy call  | Info.plist `NSLocationTemporaryUsageDescriptionDictionary`, Podfile `LocationAccuracy`                | `iosLocationAccuracySetup.test.ts` (declared only; `pod install` + device not run)                        |
| An engine message type (`MESSAGE_CATALOGUE`)           | Its `NOTIFICATION_ROUTES` trigger and every param its `deepLink` sends; default copy in en / fr / ar  | `notification-routes.spec.ts`; the copy invariants spec                                                   |
| An engine send job or sweep                            | `NotificationsModule` providers; a `CronSchedule` slot and a `CronLockName`                           | `notification-engine-registration.spec.ts`, `cron-schedule.spec.ts`                                       |
| An Android channel (`NotificationAndroidChannel`)      | `MainActivity.createNotificationChannel`; its name strings in `values` / `values-fr` / `values-ar`    | mobile `androidNotificationChannels.test.ts` (Kotlin read, not built)                                     |
| A mobile request to the API outside `apiClient`        | `...APP_BUILD_HEADERS` in its headers (or a reason in the ratchet)                                    | mobile `appBuildHeaders.ratchet.test.ts`                                                                  |
| A mobile native module (`NativeModules[...]`)          | Its package in `MainApplication`, the same `NAME` in Kotlin and JS                                    | `androidAppUpdateChain.test.ts` (AppBuild, InAppUpdate; Kotlin read, not built)                           |
| A write that makes a shop `ACTIVE`                     | A call to `ensureDefaultBagListingSafely` in that function, and its entry in the spec's writer list   | `availability/__tests__/activation-paths.spec.ts`; behaviour in `default-bag-listing.integration.spec.ts` |
| A publish-gate refusal code                            | `PUBLISH_GATE_ERROR_CODES` in `packages/shared`, the en / fr / ar catalogs, each client's copy        | `offers/__tests__/publish-gate-codes.spec.ts`, `shared-error-codes.spec.ts`; web `type-check`             |
| An offer category id                                   | Nothing else: `OFFER_ITEM_IDS` is built from `OFFER_CATEGORY_IDS` plus `other`                        | shared `offer-items.schema.spec.ts`; `offer-items-openapi.spec.ts`                                        |
| The brand leaf (`leaf-logo.svg`, `green-logo.svg`)     | Rerun `icons:generate` (every app and web icon)                                                       | `appIcons.test.ts` (hash lock), `logoParity.test.ts`                                                      |

**What the key checks cannot see.** Web `used-keys.test.ts` checks en, fr and ar
itself. Mobile `usedKeys.test.ts` checks en only and leaves fr and ar to
`localeParity.test.ts`, and plural forms to `plurals.test.ts`. Neither checks a
key built at runtime from a value with no literal type (a template key over a
plain string): both count those and move on, so a table of such keys needs its
own test. A `t` handed to an exported function or component, typed as
next-intl's translator or as a bare `(key: string) => string`, is listed as
unresolved until its namespace is known; call `useTranslations` where the keys
are used.

### The one with no automated proof

**Backend type ↔ frontend type.** They are hand-mirrored across the HTTP
boundary, so nothing compares them. `CommissionLedgerRow.createdAt` stayed
`string` in `apps/web` after the backend began returning `string | null`, and
the compiler was satisfied on both sides. Prefer generated types
(`packages/shared`, `pnpm generate`) for anything new.

### Response envelope shape: proved per route, where documented

`/offers/expiring` is double-nested - `OffersService` returns `{ data, total }`
and the controller wraps it again - so `r.data.data` is the wrapper, not the
array. A call site cast it with `as ExpiringOfferItem[]` and shipped
`.map is not a function`. The HTTP specs of notifications, favorites and the
offer lists now hold every 2xx body they receive to
`packages/shared/openapi.json` (`assertFetchContract` /
`assertResponseContract`, `docs/decisions/0001-api-contract-check.md`): the
envelope, the status, and `data` against the route's documented schema. A route
with no documented body fails the check, so a new HTTP spec on it means
documenting it first. What it cannot see: a route no HTTP spec calls, extra
fields (nothing sets `additionalProperties: false`), and error bodies. Not yet
adopted: `GET /offers/{id}` and the `PATCH /offers/{id}` family, which send the
raw offer document and have no response DTO.

---

## `as` is how a chain breaks silently

Both of those reached production because a cast told the compiler to stop
looking. `as` does not convert anything; it only removes the one check that
would have caught the mismatch.

```ts
const items = (data ?? []) as ExpiringOfferItem[]; // data was the envelope
```

Unwrap in the hook so every consumer gets the real shape, and let the call site
be plainly typed. If a cast genuinely is needed, the comment must say what makes
it safe.

---

## Before saying a feature is done

Not a checklist to admire - run them.

1. **Grep for the thing you added.** `grep -rn "<newKey>" apps/` should find the
   declaration _and_ every resolver. One hit means half a chain.
2. **Run the gate for the scope** (CLAUDE.md § Verification Gates).
3. **Open the feature in `fr` and `ar`**, not only `en`. A missing key renders
   as a raw path, and English is usually the locale that has it.
4. **Break it and confirm the suite fails.** If nothing goes red, the chain has
   no check - add one, per the rule above.
