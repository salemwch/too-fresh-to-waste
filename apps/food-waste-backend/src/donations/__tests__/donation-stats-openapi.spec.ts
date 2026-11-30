/**
 * `GET /donations/stats` and `GET /admin/donations/pool` answer `data: null`
 * while no pool is shown: they stopped creating one on a read (owner,
 * 2026-11-14). The null is documented by `nullableRef`; this holds the
 * document the controllers build to the committed `openapi.json`, so a lost
 * null branch fails here instead of at the next `pnpm generate`.
 */
import {
  buildOpenApiDocument,
  committedOpenApiDocument,
} from '../../../test/helpers/openapi-document';
import { DonationsAdminController } from '../donations-admin.controller';
import { DonationsController } from '../donations.controller';

import type { OpenAPIObject } from '@nestjs/swagger';

const ROUTES = ['/api/v1/donations/stats', '/api/v1/admin/donations/pool'] as const;

/** The JSON body a route answers with 200. */
const okBody = (document: OpenAPIObject, path: string): unknown =>
  (document.paths[path]?.get?.responses['200'] as { content?: Record<string, unknown> })?.content?.[
    'application/json'
  ];

describe('openapi.json documents the null the donation fund reads answer', () => {
  let built: OpenAPIObject;
  const committed = committedOpenApiDocument();

  beforeAll(async () => {
    built = await buildOpenApiDocument([DonationsController, DonationsAdminController]);
  });

  it.each(ROUTES)('GET %s: the pool or null, in the controller and openapi.json', path => {
    expect(okBody(built, path)).toEqual({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/DonationStatsResponseDto' },
          { type: 'object', nullable: true, enum: [null] },
        ],
      },
    });
    expect(okBody(committed, path)).toEqual(okBody(built, path));
  });
});
