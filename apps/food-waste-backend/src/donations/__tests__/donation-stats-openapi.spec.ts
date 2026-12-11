/**
 * `GET /donations/stats` answers `data: null` while no pool is shown: it
 * stopped creating one on a read (owner, 2026-11-14). The null is documented
 * by `nullableRef`; this holds the document the controller builds to it, so a
 * lost null branch fails here. `GET /admin/donations/pool` always answers the
 * five goals (a goal with no pool is shown empty), never null.
 * That openapi.json carries the same bodies is
 * `test/contract/openapi-document-sync.spec.ts`, for every route.
 */
import { buildOpenApiDocument } from '../../../test/helpers/openapi-document';
import { DonationsAdminController } from '../donations-admin.controller';
import { DonationsController } from '../donations.controller';

import type { OpenAPIObject } from '@nestjs/swagger';

/** The JSON body a route answers with 200. */
const okBody = (document: OpenAPIObject, path: string): unknown =>
  (document.paths[path]?.get?.responses['200'] as { content?: Record<string, unknown> })?.content?.[
    'application/json'
  ];

describe('the donation fund reads document what they answer', () => {
  let built: OpenAPIObject;

  beforeAll(async () => {
    built = await buildOpenApiDocument([DonationsController, DonationsAdminController]);
  });

  it('GET /donations/stats: the fund or null', () => {
    expect(okBody(built, '/api/v1/donations/stats')).toEqual({
      schema: {
        anyOf: [
          { $ref: '#/components/schemas/DonationStatsResponseDto' },
          { type: 'object', nullable: true, enum: [null] },
        ],
      },
    });
  });

  it('GET /admin/donations/pool: the five goals, never null', () => {
    expect(okBody(built, '/api/v1/admin/donations/pool')).toEqual({
      schema: { $ref: '#/components/schemas/DonationGoalsOverviewDto' },
    });
  });
});
