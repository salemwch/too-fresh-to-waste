/**
 * `PATCH /establishments/:id` documents the body it validates: every field
 * `UpdateEstablishmentDto` accepts, none of them required, the website
 * nullable (null removes it), as JSON or as a form with photos. The body was
 * documented as an empty object while `PartialType` came from
 * `@nestjs/mapped-types`, which copies the validation and drops the OpenAPI
 * metadata. That openapi.json carries this document is
 * `test/contract/openapi-document-sync.spec.ts`.
 */
import type { OpenAPIObject } from '@nestjs/swagger';
import { getMetadataStorage } from 'class-validator';

import { buildOpenApiDocument } from '../../../test/helpers/openapi-document';
import { UpdateEstablishmentDto } from '../DTO/update-establishment.dto';
import { EstablishmentsController } from '../establishments.controller';

interface SchemaObject {
  properties?: Record<string, { nullable?: boolean }>;
  required?: string[];
}

/** Every property class-validator checks on the body, its parents' included. */
function validatedProperties(): string[] {
  const metadata = getMetadataStorage().getTargetValidationMetadatas(
    UpdateEstablishmentDto,
    '',
    true,
    false,
  );
  return [...new Set(metadata.map(m => m.propertyName))].sort();
}

describe('PATCH /establishments/:id documents its body', () => {
  let document: OpenAPIObject;
  let body: SchemaObject;

  beforeAll(async () => {
    document = await buildOpenApiDocument([EstablishmentsController]);
    body = document.components?.schemas?.['UpdateEstablishmentDto'] as SchemaObject;
  });

  it('documents every field the body is validated on, and requires none', () => {
    expect(validatedProperties()).toContain('description');
    expect(Object.keys(body.properties ?? {}).sort()).toEqual(validatedProperties());
    expect(body.required ?? []).toEqual([]);
  });

  it('documents the website as nullable: null removes it', () => {
    expect(body.properties?.['website']).toMatchObject({ type: 'string', nullable: true });
  });

  it('takes the body as JSON or as a form with photos', () => {
    const content = document.paths['/api/v1/establishments/{id}']?.patch?.requestBody as {
      content: Record<string, { schema: unknown }>;
    };
    const ref = { $ref: '#/components/schemas/UpdateEstablishmentDto' };
    expect(content.content).toEqual({
      'application/json': { schema: ref },
      'multipart/form-data': { schema: ref },
    });
  });
});
