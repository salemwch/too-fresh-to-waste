/**
 * A body whose fields are all optional is documented as optional on the auth
 * routes.
 *
 * The routes that ask for the current password before a sensitive change
 * (signing devices out, closing the account, turning two-step on) take no
 * password from an account without one: the body may be absent, and the
 * server reads that as "no password" (the HTTP specs send none:
 * `signed-in-devices` and `mfa-settings`). `@nestjs/swagger` marks every
 * `@Body()` required unless told otherwise, so the clients' generated types
 * demanded a body the server never needs. The document is built here from
 * the controller itself, with no database, as the running app builds it
 * (`main.ts`: URI versioning under `api/v`, default version 1).
 *
 * That openapi.json carries the same bodies is
 * `test/contract/openapi-document-sync.spec.ts`, for every route.
 */
import { buildOpenApiDocument } from '../../../test/helpers/openapi-document';
import { AuthController } from '../auth.controller';

interface Operation {
  requestBody?: { required?: boolean; content?: unknown };
}
type Paths = Record<string, Record<string, Operation>>;

/** The routes whose body carries only an optional current password (and, for closing, a reason). */
const OPTIONAL_BODIES: ReadonlyArray<[string, string]> = [
  ['post', '/api/v1/auth/terminate-session/{sessionId}'],
  ['post', '/api/v1/auth/sessions/end-others'],
  ['post', '/api/v1/auth/logout-all'],
  ['delete', '/api/v1/auth/me'],
  ['post', '/api/v1/auth/mfa/setup'],
];

describe('the auth routes document an optional body as optional', () => {
  let built: Paths;

  beforeAll(async () => {
    built = (await buildOpenApiDocument([AuthController])).paths as unknown as Paths;
  });

  it.each(OPTIONAL_BODIES)('%s %s: the body is optional', (method, path) => {
    expect(built[path]?.[method]?.requestBody?.required).toBe(false);
  });
});
