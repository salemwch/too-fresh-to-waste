---
status: in-progress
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

## Open questions

- Non-blocking: tag stripping of query text (search keys keep "<pizza>" as words
  today, `my-offers-search` spec). Only if step 1 finds a query value rendered
  as HTML anywhere.
