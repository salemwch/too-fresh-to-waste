/**
 * `packages/shared/openapi.json` documents every operation the API serves,
 * exactly as the app builds it, and nothing the API does not serve.
 *
 * The web and mobile types are generated from that file, and the HTTP specs
 * hold response bodies to it (`assertFetchContract`). The parity specs before
 * this one each compared a few named routes (the offers' parameters, the
 * preferences, the donation stats, the auth request bodies), so a route or a
 * schema outside them could drift unseen until the next `pnpm generate`.
 *
 * The document is built from every controller AppModule mounts, with no
 * database (AppModule is imported, never compiled), as `main.ts` builds it.
 * Importing AppModule runs `ConfigModule.forRoot`, hence `isolateAppModuleEnv`
 * first: no `.env` is read and every credential is a placeholder.
 *
 * On a failure: rebuild the drifted operations into openapi.json from the
 * controller (never by hand), then `pnpm --filter @foodwaste/shared spec:generate`.
 */
import type { OpenAPIObject } from '@nestjs/swagger';

import { EstablishmentsController } from '../../src/establishments/establishments.controller';
import { isolateAppModuleEnv } from '../helpers/app-module-env';
import {
  buildOpenApiDocument,
  committedOpenApiDocument,
  controllersOf,
} from '../helpers/openapi-document';

type Paths = Record<string, Record<string, unknown>>;

/** Each `METHOD path` of a document, with its operation. */
function operationsOf(document: OpenAPIObject): Map<string, unknown> {
  const operations = new Map<string, unknown>();
  for (const [path, methods] of Object.entries(document.paths as Paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      operations.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
  return operations;
}

/**
 * A value as JSON with every object's keys in order: key order means nothing
 * in OpenAPI, and the same decorators list them in a different order from one
 * build to another (a nullable nested type puts `type` first or last).
 * Array order is kept: it is the order of `enum`, `required`, `parameters`.
 */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : inner,
  );
}

describe('openapi.json is the document the API serves', () => {
  let controllers: unknown[] = [];
  let served = new Map<string, unknown>();
  let servedSchemas: Record<string, unknown> = {};
  const committed = committedOpenApiDocument();
  const documented = operationsOf(committed);
  const documentedSchemas = (committed.components?.schemas ?? {}) as Record<string, unknown>;

  beforeAll(async () => {
    const restoreEnv = isolateAppModuleEnv();
    try {
      const { AppModule } = await import('../../src/app.module');
      controllers = await controllersOf(AppModule);
    } finally {
      restoreEnv();
    }
    const built = await buildOpenApiDocument(controllers as never);
    served = operationsOf(built);
    servedSchemas = (built.components?.schemas ?? {}) as Record<string, unknown>;
  }, 120_000);

  it('builds the whole API, not a part of it', () => {
    expect(controllers).toContain(EstablishmentsController);
    expect(served.size).toBeGreaterThan(300);
  });

  it('every operation served is documented, exactly as served', () => {
    const drift = [...served]
      .filter(([key, operation]) => canonical(operation) !== canonical(documented.get(key)))
      .map(([key]) => (documented.has(key) ? `${key}: differs` : `${key}: not in openapi.json`));
    expect(drift).toEqual([]);
  });

  it('openapi.json documents no operation the API does not serve', () => {
    expect([...documented.keys()].filter(key => !served.has(key))).toEqual([]);
  });

  it('every schema the API builds is in openapi.json as built', () => {
    const drift = Object.keys(servedSchemas).filter(
      name => canonical(servedSchemas[name]) !== canonical(documentedSchemas[name]),
    );
    expect(drift).toEqual([]);
  });
});
