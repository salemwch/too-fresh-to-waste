/**
 * The offers controller documents the offer bodies (what an offer holds, its
 * categories, the created offer, the list card) under the names the web and
 * mobile types are generated from, and the items an offer holds. Built from
 * the controller, with no database (`openapi-document.ts`). That openapi.json
 * carries each schema as built is `test/contract/openapi-document-sync.spec.ts`.
 */
import { buildOpenApiDocument } from '../../../test/helpers/openapi-document';
import { OffersController } from '../offers.controller';

const SCHEMAS = [
  'OfferItemDto',
  'CreateOfferDto',
  'UpdateOfferDto',
  'CreatedOfferDto',
  // The list card: the web marks a daily bag from its `listingId`.
  'OfferCardDto',
] as const;

describe('the offers controller documents the offer bodies', () => {
  let built: Record<string, unknown>;

  beforeAll(async () => {
    built = (await buildOpenApiDocument([OffersController])).components?.schemas ?? {};
  });

  it.each(SCHEMAS)('%s is documented under that name', name => {
    expect(built[name]).toBeDefined();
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
