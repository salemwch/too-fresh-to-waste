---
status: done
scope: backend
gate:
  pnpm --filter @foodwaste/backend check:all && pnpm --filter @foodwaste/backend
  test:db:local
---

## Intent

Settle the Express 5 finding (`GlobalSanitizationMiddleware` never rewrites
`req.query`, which is a getter in Express 5) with evidence: prove whether any
route lets a query parameter change a MongoDB query's meaning. Fix only the
routes that do, with strict DTOs and explicit allowlists. No new generic
middleware.

## What is already known (merchant-offer-shortcuts, 2026-11-08)

- Express 5's default "simple" query parser (`querystring`) never builds a
  nested object: `?status[$ne]=x` arrives as the key `status[$ne]`, a string.
- A repeated key does build an array: `?status=a&status=b`.
- Routes with a DTO run `whitelist` + `forbidNonWhitelisted` and refuse unknown
  keys; typed fields refuse arrays where a string is declared.
- Body sanitizing works (`req.body` is reassigned).

## Plan (files)

1. Inventory: every `@Query(` in `src/**/*.controller.ts` without a DTO class,
   and every service that puts a query value into a filter, `$regex`, `$where`,
   `$expr` or a sort key. Output a table: route, parameter, how it reaches
   Mongo, verdict.
2. Prove it,
   `src/common/__tests__/query-parameter-injection.integration.spec.ts` (new,
   real HTTP and MongoDB, the app's parser setting): for each route in the
   table, `?k[$ne]=x`, `?k[$gt]=`, `?k=a&k=b`, `?k[]=a`, `?k=%00`, a 10 kB
   value, regex metacharacters, a malformed ObjectId. Assert the status and that
   the result set is what the plain value would give.
3. Fix only what step 2 shows: a strict DTO (`@IsString`, `@IsIn`, `@MaxLength`,
   `@ObjectIdQuery`), an explicit sort-field allowlist, regex built through the
   existing `addWordsSearch` escaping. Each fix with its failing case first.
4. Pin the parser: a test that fails if `query parser` is switched to `extended`
   (which would allow nested objects), since every conclusion above rests on it.
5. `GlobalSanitizationMiddleware`: document that it covers body and params only,
   or remove its dead query branch. No replacement middleware.

## Inventory (step 1, 2026-12-07)

155 query parameters examined (named `@Query('x')` and whole-object `@Query()`
without a decorated DTO); 131 safe. A correction to the premise above: the
global ValidationPipe has `transform: true`, so a `string`-typed parameter
receives `String(value)` (`"a,b"` for a repeated key), a `number` one `+value`
(NaN possible) and a `boolean` one `true` only for `'true'`; only `string[]`,
union and interface types arrive as sent. So no regex or array-crash site
exists. What does (each read in the code before fixing):

| Route                                                                                                    | Parameter                               | What it did                                                                                                                | Fix owner |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------- |
| public `POST /geolocation/establishments`, `map-establishments`, `quick-search`; `POST /geolocation/all` | `onlyActive`                            | any value but `true` widened the filter to every status but REJECTED: pending and suspended shops to anonymous callers     | wave A    |
| same controller                                                                                          | `establishmentTypes`, `offerCategories` | one value arrives as a bare string: `$in: "bakery"`, 500                                                                   | wave A    |
| same controller                                                                                          | `radius`, quick-search `limit`          | NaN, negative or fractional reach `$geoNear` / `$limit`, 500                                                               | wave A    |
| `GET /subscription/verify`                                                                               | `paymentRef`                            | sent unencoded into the Konnect URL path with our key before any lookup; any merchant got the establishment of any payment | wave A    |
| about 70 admin and list routes                                                                           | `page`, `limit`                         | no minimum: NaN, 0 or negative skip / limit (500), `limit=0` unbounded                                                     | wave B    |
| inventory, admin user management                                                                         | `days`                                  | NaN to an Invalid Date, 500                                                                                                | wave B    |
| admin commission list, moderation logs                                                                   | `sortBy`, `sortOrder`                   | any field name into `$sort`, no runtime allowlist                                                                          | wave B    |
| `GET /moderation/logs`                                                                                   | every filter                            | `ModerationLogQueryDto` has no validators, so any filter key is refused: the route works only unfiltered                   | wave B    |
| moderation stats                                                                                         | `startDate`, `endDate`                  | an unparseable date reaches `toISOString` / Mongo, 500                                                                     | wave B    |
| admin `GET /users`                                                                                       | errors                                  | its own catch returned MongoDB's raw error text                                                                            | wave B    |

## Decisions

- 2026-12-07, step 4: the parser is now set explicitly (`query parser` `simple`)
  in `applyExpressSettings` (`common/utils/express-settings.util.ts`), which
  also holds `trust proxy` and `x-powered-by`, moved out of `main.ts` so a test
  applies the real settings. `express-settings.spec.ts` observes them over HTTP;
  `extended`, a hop count for `trust proxy` and `x-powered-by` left on each fail
  it.
- 2026-12-07, step 5: proved over HTTP that the middleware's query and
  route-parameter branches never reached a controller on Express 5 (the
  controller received `<b>7</b>`, `<i>x</i>` and `k[$ne]` as sent, while the
  body lost its markup). Removed them rather than documenting dead code;
  `global-sanitization-http.spec.ts` passes unchanged against the old
  middleware, so the removal changes no behaviour. The docs that said "all
  inputs" (security rule 4, common README, reviews and search docs, `main.ts`)
  now say bodies.

- 2026-12-07, steps 2-3, wave A (geolocation, subscription): proximity searches
  list ACTIVE shops only (`onlyActive` removed); list filters go through
  `QueryList` (one value, a comma list or a repeated key, unknown values
  ignored); radius, limit and the quick-search centre through `QueryNumber` with
  the bounds in `geolocation/constants/search-bounds.constant.ts` and
  `common/constants/coordinates.constant.ts` (every DTO that took a latitude,
  longitude or radius now reads them there). `GET /subscriptions/verify` checks
  the reference's shape, encodes it as one path segment and looks the payment up
  within the caller's shops. `nearby-establishments/:offerId` reads the id from
  the path it declares (it read the query). Konnect's boot log says whether the
  key is set, never any of it.
- 2026-12-07, steps 2-3, wave B (lists): `PageQuery`, `LimitQuery` (clamps to
  its max), `DaysQuery`, `OneOfQuery`, `IsoDateQuery` on 32 page/limit sites;
  commission and moderation-log sorts allowlisted; `ModerationLogQueryDto`
  validated; admin `GET /users` errors go to the global filter. `LIMIT_TOO_HIGH`
  left the catalogs (nothing sends it). `query-params-registration.spec.ts`
  fails on a raw `page` or `limit` `@Query`.
- 2026-12-07, one module: wave A's `QueryNumber` and `QueryList` were a second
  pipe family that ran after the global pipe's coercion (`''` arrived as 0).
  Merged into `common/pipes/query-params.pipe.ts`, which reads the raw value and
  documents each parameter in OpenAPI, so a blank number is now
  VALIDATION_NUMBER, not VALIDATION_MIN. Rejected: keeping both (two 400 shapes
  for one kind of mistake). The field-error shape stays for `QueryNumber` (its
  bounds are params the copy names); page, limit and days keep their single
  codes.

- 2026-12-07, the remaining sorts: eight more list DTOs put `sortBy` into a sort
  as any text (admin users and shops, orders, favourites, inventory, reports,
  moderation actions, SMS opt-outs). Each now checks it with `@IsIn` against a
  list beside its DTO; the customer and admin order lists share
  `orders/constants/order-sort-keys.constant.ts`. No client sends a key outside
  them (web and mobile read). Two `sortBy` reach no sort and are listed as such
  in the spec, not changed: `AggregationOptionsDto` (nothing reads it) and
  `PaymentQueryDto` (the payment list always sorts by `createdAt` for its
  cursor). `common/dto/__tests__/sort-key-allowlists.spec.ts`: the global pipe
  on every list DTO (114 cases, 65 red on the old DTOs) and a source scan that
  fails on a new `sortBy` without `@IsIn` / `@IsEnum` or a plain
  `@Query('sortBy')`. `openapi.json` rebuilt for the four documented ones.

## Open questions

- Non-blocking: tag stripping of query text (search keys keep "<pizza>" as words
  today, `my-offers-search` spec). Only if step 1 finds a query value rendered
  as HTML anywhere.
