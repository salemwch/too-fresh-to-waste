# 0001 - API contract check in the backend integration specs

- Status: accepted
- Date: 2026-10-31
- Scope: backend tests (`apps/food-waste-backend/test/helpers/api-contract.ts`),
  `packages/shared/openapi.json`

## Context

The response envelope had no automated proof. It was the only registration chain
in `.claude/rules/registration-chains.md` with a written incident and no check:
`/offers/expiring` is double-wrapped (`OffersService` returns `{ data, total }`
and the controller wraps it again), a web call site cast `r.data.data` to an
array, and `.map is not a function` reached production with every test green.

The backend publishes its contract as OpenAPI 3.0 (`@nestjs/swagger`, committed
to `packages/shared/openapi.json`, the source of the generated client types).
The integration specs already make real HTTP calls against real MongoDB (`fetch`
against `app.listen(0)`), so the bodies they receive are the real wire shape.
What was missing is holding those bodies to the published document.

A survey of the document on 2026-10-31: 483 operations, 121 with a documented
2xx body schema (131 after this change). Every component schema but eight
compiles under Ajv strict mode (the eight have `type: 'someResponseDto'`, a
string where a class reference was meant).

## Options considered

### A. Own helper on Ajv (chosen)

A test helper that loads `openapi.json` once, registers it in Ajv under its own
id (so `#/components/schemas/...` refs resolve unchanged) and validates the body
a spec received, for that method, path and status.

- Ajv: MIT, `ajv-validator/ajv`, active (latest release v8.20.0, 2026-04-24;
  last push 2026-09-06). 8.18.0 is already in the lockfile (root override
  `ajv: ^8.18.0`, pulled by `@angular-devkit/core` among others), so the direct
  devDependency pins the version already resolved instead of adding a second
  copy. `ajv-formats` 3.0.1: MIT, `ajv-validator/ajv-formats`, already resolved
  for the same reason. Both pinned exactly in the backend `devDependencies`.
- OpenAPI 3.0 dialect, from the Ajv docs
  ([json-schema.html, "OpenAPI support"](https://ajv.js.org/json-schema.html);
  [strict-mode.html](https://ajv.js.org/strict-mode.html)): `nullable` is
  supported by default; `discriminator` needs the `discriminator: true` option;
  OpenAPI's annotation keywords (`example`, `xml`, `externalDocs`, `x-*`) are
  registered with `addVocabulary` so strict mode keeps rejecting any other
  unknown keyword (a typo such as `maxLenght` fails instead of being ignored);
  `int32`, `int64`, `float`, `double`, `byte`, `binary`, `password` come from
  ajv-formats. Ajv's default class is draft-07, a superset of the OpenAPI 3.0
  schema object for every keyword the document uses (no boolean
  `exclusiveMinimum`, no `$ref` with siblings, no `nullable` without `type`
  today; any of those would fail compilation loudly, not pass).
- Pros: no new package in the tree; fits `fetch` and the existing specs; one
  file, unit-tested on its own; the error names the field and the route.
- Cons: the path matching and response lookup are ours to maintain (about 100
  lines, pinned by `test/helpers/api-contract.spec.ts`).

### B. `jest-openapi` (OpenAPIValidators)

`expect(res).toSatisfyApiSpec()` matcher. MIT,
`openapi-library/OpenAPIValidators`. Last release v0.14.2 on 2022-01-03, last
push 2023-03-04, 53 open issues: unmaintained for over three years. It expects
axios, request-promise, supertest, superagent or chai-http responses (its
README), not `fetch`. Rejected: an unmaintained test dependency in a repo that
keeps its tree audited (`.claude/rules/dependencies.md`).

### C. `express-openapi-validator`

Express middleware that validates requests and, with `validateResponses`,
responses. MIT, `cdimascio/express-openapi-validator`, active (v5.6.2,
2026-01-20; pushed 2026-10-31). Rejected for this use: it validates inside the
app, so each test module would mount it and every request would also be
validated against the document, overlapping the `class-validator` pipe that is
the real input boundary (and answering in its own error format, not the app's).
It brings its own Ajv. Running it in production was not considered: a response
failing validation at runtime is a 500 for the user, not a failed test.

## Decision

Option A. `assertResponseContract({ method, path, status, body })` and
`assertFetchContract(method, path, res)` in
`apps/food-waste-backend/test/helpers/api-contract.ts`. For a 2xx reply it
checks:

1. the operation exists for that method and path (`/api/v1` added, else the path
   as called for a version-neutral route; a literal segment preferred to
   `{param}`; an equal tie is an error);
2. the status is documented (exact, then `2XX`, then `default`);
3. a 204 has no body and documents none;
4. otherwise the body is `TransformInterceptor`'s envelope (`status` equal to
   the HTTP status, `data`, `timestamp`, optional `message` / `meta`, nothing
   else);
5. `data` matches the documented `application/json` schema, and a documented
   response without a body schema means `data` is `null`.

It never skips: an undocumented route, status or body fails the spec, which is
how the gap becomes visible. Error replies (non-2xx) are not checked: their body
is `AllExceptionsFilter`'s and the document does not describe it.

## Consequences

- Adopted in the HTTP specs of notifications (consent routes, device token,
  engine admin, send open, offers-channel eligibility), favorites (check,
  request validation, write guards) and offers (list visibility, with a new
  `GET /offers/expiring` case). Breaking a shape was seen to fail them:
  double-wrapping `/offers/urgent` (`must be array`), dropping
  `OfferCard.isFeatured` (`must have required property 'isFeatured'`),
  `success: 'yes'` on `DELETE /notifications/device-token`.
- Documentation fixed where the gap was plain:
  `POST /notifications/device-token` answered 201 while documenting 200; both
  device-token routes, `POST /favorites`, `PUT /favorites/{id}`,
  `POST /favorites/bulk/add`, the offer card lists (`GET /offers`,
  `/offers/urgent`, `/offers/my-offers`, `/offers/establishment/{id}`) and
  `GET /offers/expiring` had no body schema. `/offers/expiring` is documented as
  it ships (`ExpiringOffersPageDto`, `data: { data, total }`); removing the
  second level is a behaviour change for the web admin hook, left for its own
  change.
- Routes still undocumented, so their specs do not adopt the check yet:
  `GET /offers/{id}` and the `PATCH /offers/{id}` family (`/status`,
  `/reactivate`, `/enable`, `/disable`, `/feature`, `/unfeature`,
  `/confirm-sale`) and `DELETE /offers/{id}`, which send the raw offer document.
  Documenting them needs an offer detail response DTO; until then
  `offer-detail-visibility`, `offer-update-lifecycle` and
  `offer-write-authorization` keep their own assertions only.
- Not checked: unknown extra fields (the document has no
  `additionalProperties: false`, so a leaked field passes), and request bodies.
- A spec that adopts the check reads `packages/shared/openapi.json`, so a DTO
  change now needs the document regenerated in the same change, or the spec
  fails. That is the point: it is the same document the clients' types come
  from.
