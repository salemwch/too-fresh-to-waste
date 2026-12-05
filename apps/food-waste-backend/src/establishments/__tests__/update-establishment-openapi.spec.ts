/**
 * `PATCH /establishments/:id` documents the body it validates: every field
 * `UpdateEstablishmentDto` accepts, none of them required, the website
 * nullable (null removes it), as JSON or as a form with photos. The body was
 * documented as an empty object while `PartialType` came from
 * `@nestjs/mapped-types`, which copies the validation and drops the OpenAPI
 * metadata. That openapi.json carries this document is
 * `test/contract/openapi-document-sync.spec.ts`.
 */
import { ESTABLISHMENT_IMAGES_MAX } from '@foodwaste/shared';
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

  it('takes the fields as JSON, or the same fields and photos as a form', () => {
    const operation = document.paths['/api/v1/establishments/{id}']?.patch as unknown as {
      requestBody: { content: Record<string, { schema: unknown }> };
    } & Record<string, unknown>;
    expect(operation.requestBody.content).toEqual({
      'application/json': { schema: { $ref: '#/components/schemas/UpdateEstablishmentDto' } },
      'multipart/form-data': {
        schema: { $ref: '#/components/schemas/UpdateEstablishmentFormDto' },
      },
    });
    expect(Object.keys(operation).filter(key => key.startsWith('x-'))).toEqual([]);
  });

  it('the form holds every JSON field, and the photos as files', () => {
    const form = document.components?.schemas?.['UpdateEstablishmentFormDto'] as {
      allOf?: unknown[];
      properties?: Record<string, unknown>;
    };
    const fields = form.properties ?? {};
    expect(form.allOf ?? []).toEqual([]);
    expect(Object.keys(fields).sort()).toEqual([...validatedProperties(), 'images'].sort());
    expect(fields['images']).toMatchObject({
      type: 'array',
      items: { type: 'string', format: 'binary' },
      maxItems: ESTABLISHMENT_IMAGES_MAX,
    });
    expect(body.properties).not.toHaveProperty('images');
  });
});
