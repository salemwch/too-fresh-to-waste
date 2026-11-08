/**
 * The query and path parameters `packages/shared/openapi.json` documents for
 * the offers routes are the ones the controller declares.
 *
 * The web builds its request types from that file (`pnpm generate`), and
 * `assertFetchContract` checks response bodies only, so a query parameter
 * renamed or dropped in a DTO while the file kept the old name compiled on
 * both sides and answered 400 to every request that used it. The document is
 * built here from the controller itself, with no database, as the running app
 * builds it (`main.ts`: URI versioning under `api/v`, default version 1).
 */
import { readFileSync } from 'node:fs';

import { VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: unknown;
}
type Paths = Record<string, Record<string, { parameters?: Parameter[] }>>;

// Resolved through the workspace package, as `test/helpers/api-contract.ts` does:
// a path counted up from `__dirname` points elsewhere from a copy of the
// sources (StrykerJS runs them from `.stryker-tmp`).
const OPENAPI = require.resolve('@foodwaste/shared/openapi.json');

/** A route's parameters, by place and name, independent of declaration order. */
function byName(parameters: Parameter[] = []): Record<string, Parameter> {
  return Object.fromEntries(parameters.map(p => [`${p.in}:${p.name}`, p]));
}

describe('openapi.json documents the parameters the offers routes take', () => {
  let built: Paths;
  const committed = (JSON.parse(readFileSync(OPENAPI, 'utf8')) as { paths: Paths }).paths;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: {} },
        { provide: SupabaseStorageService, useValue: {} },
      ],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1', prefix: 'api/v' });
    built = SwaggerModule.createDocument(app, new DocumentBuilder().build()).paths as Paths;
    await app.close();
  });

  it('builds the offers routes', () => {
    expect(Object.keys(built)).toContain('/api/v1/offers/my-offers');
  });

  it('every offers route and method is in openapi.json with the same parameters', () => {
    const drift: string[] = [];
    for (const [path, methods] of Object.entries(built)) {
      for (const [method, operation] of Object.entries(methods)) {
        const documented = committed[path]?.[method];
        if (!documented) {
          drift.push(`${method.toUpperCase()} ${path}: missing from openapi.json`);
          continue;
        }
        const want = byName(operation.parameters);
        const have = byName(documented.parameters);
        for (const key of new Set([...Object.keys(want), ...Object.keys(have)])) {
          if (JSON.stringify(sorted(want[key])) !== JSON.stringify(sorted(have[key]))) {
            drift.push(`${method.toUpperCase()} ${path} ${key}`);
          }
        }
      }
    }
    // Regenerate with `pnpm generate` in packages/shared (backend running).
    expect(drift).toEqual([]);
  });
});

/** A JSON value with its object keys in a fixed order, so key order is no difference. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, sorted(v)]),
    );
  }
  return value;
}
