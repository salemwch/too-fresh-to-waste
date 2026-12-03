/**
 * The offer body schemas `packages/shared/openapi.json` documents (what an
 * offer holds, its categories, the created offer) are the ones the DTOs
 * declare. The web and mobile types are generated from that file, so a field
 * added to a DTO and not to the file would compile on both sides and never be
 * sent. Built from the controller, with no database (`openapi-document.ts`).
 */
import {
  buildOpenApiDocument,
  committedOpenApiDocument,
} from '../../../test/helpers/openapi-document';
import { OffersController } from '../offers.controller';

const SCHEMAS = [
  'OfferItemDto',
  'CreateOfferDto',
  'UpdateOfferDto',
  'CreatedOfferDto',
  // The list card: the web marks a daily bag from its `listingId`.
  'OfferCardDto',
] as const;

describe('openapi.json documents the offer bodies the DTOs declare', () => {
  let built: Record<string, unknown>;
  const committed = committedOpenApiDocument().components?.schemas ?? {};

  beforeAll(async () => {
    built = (await buildOpenApiDocument([OffersController])).components?.schemas ?? {};
  });

  it.each(SCHEMAS)('%s is the same in the file as in the code', name => {
    expect(built[name]).toBeDefined();
    expect(committed[name]).toEqual(built[name]);
  });

  it('documents the items and the canonical categories', () => {
    const create = built['CreateOfferDto'] as { properties: Record<string, unknown> };
    expect(create.properties['items']).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/OfferItemDto' },
    });
    expect(create.properties['categories']).toMatchObject({ type: 'array' });
  });
});
