/**
 * The request bodies `packages/shared/openapi.json` documents for the auth
 * routes are the ones the controller declares, and a body whose fields are
 * all optional is documented as optional.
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
 */
import { readFileSync } from 'node:fs';

import { VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AuthController } from '../auth.controller';

interface Operation {
  requestBody?: { required?: boolean; content?: unknown };
}
type Paths = Record<string, Record<string, Operation>>;

// Resolved through the workspace package, as `test/helpers/api-contract.ts` does.
const OPENAPI = require.resolve('@foodwaste/shared/openapi.json');

/** The routes whose body carries only an optional current password (and, for closing, a reason). */
const OPTIONAL_BODIES: ReadonlyArray<[string, string]> = [
  ['post', '/api/v1/auth/terminate-session/{sessionId}'],
  ['post', '/api/v1/auth/sessions/end-others'],
  ['post', '/api/v1/auth/logout-all'],
  ['delete', '/api/v1/auth/me'],
  ['post', '/api/v1/auth/mfa/setup'],
];

describe('openapi.json documents the request bodies the auth routes take', () => {
  let built: Paths;
  const committed = (JSON.parse(readFileSync(OPENAPI, 'utf8')) as { paths: Paths }).paths;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [AuthController] })
      .useMocker(() => ({}))
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1', prefix: 'api/v' });
    built = SwaggerModule.createDocument(app, new DocumentBuilder().build()).paths as Paths;
    await app.close();
  });

  it.each(OPTIONAL_BODIES)(
    '%s %s: the body is optional, in the controller and in openapi.json',
    (method, path) => {
      expect(built[path]?.[method]?.requestBody?.required).toBe(false);
      expect(committed[path]?.[method]?.requestBody?.required).toBe(false);
    },
  );

  it('every auth route documents in openapi.json the request body the controller declares', () => {
    const drift: string[] = [];
    for (const [path, methods] of Object.entries(built)) {
      for (const [method, operation] of Object.entries(methods)) {
        const documented = committed[path]?.[method];
        if (documented === undefined) {
          drift.push(`${method.toUpperCase()} ${path}: missing from openapi.json`);
        } else if (
          JSON.stringify(operation.requestBody ?? null) !==
          JSON.stringify(documented.requestBody ?? null)
        ) {
          drift.push(`${method.toUpperCase()} ${path}: request body differs`);
        }
      }
    }
    // Regenerate with `pnpm generate` in packages/shared (backend running).
    expect(drift).toEqual([]);
  });
});
