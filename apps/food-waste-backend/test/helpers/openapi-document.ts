/**
 * The OpenAPI document as the running app builds it, from the given
 * controllers and with no database (`main.ts`: URI versioning under `api/v`,
 * default version 1), and the one committed in `packages/shared/openapi.json`.
 *
 * The HTTP specs hold response bodies to the committed document, not to the
 * decorators, so a decorator that drifted stayed green until the next
 * `pnpm generate`. A spec that compares the two here fails at once.
 */
import { readFileSync } from 'node:fs';

import { VersioningType, type Type } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

// Resolved through the workspace package, as `api-contract.ts` does: a path
// counted up from `__dirname` points elsewhere from a copy of the sources
// (StrykerJS runs them from `.stryker-tmp`).
const OPENAPI = require.resolve('@foodwaste/shared/openapi.json');

/** Every dependency of the controllers is an empty stub: only their decorators are read. */
export async function buildOpenApiDocument(controllers: Type<unknown>[]): Promise<OpenAPIObject> {
  const moduleRef = await Test.createTestingModule({ controllers })
    .useMocker(() => ({}))
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1', prefix: 'api/v' });
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  await app.close();
  return document;
}

export function committedOpenApiDocument(): OpenAPIObject {
  return JSON.parse(readFileSync(OPENAPI, 'utf8')) as OpenAPIObject;
}
