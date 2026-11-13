import type { ApiPropertyOptions } from '@nestjs/swagger';

/**
 * One field of an inline object schema: a plain value, or an array of plain
 * values or of a registered DTO (`{ $ref: getSchemaPath(Dto) }`; register it
 * with `@ApiExtraModels` when nothing else references it).
 */
export type InlineProperty =
  | {
      type: 'string' | 'number' | 'boolean';
      nullable?: true;
      format?: string;
      enum?: readonly string[];
      description?: string;
    }
  | {
      type: 'array';
      items: { $ref: string } | { type: 'string' | 'number'; enum?: readonly string[] };
      description?: string;
    };

/**
 * A nullable object property, written inline rather than as a `$ref`:
 * OpenAPI 3.0 has no nullable reference. `{ nullable, allOf: [$ref] }` still
 * validates `null` against the referenced object, so the contract check
 * (`test/helpers/api-contract.ts`, Ajv) refuses the `null` the route sends.
 * Every field is required and the key itself is always sent (null or an
 * object).
 */
export const nullableObject = (
  properties: Record<string, InlineProperty>,
  description?: string,
): ApiPropertyOptions =>
  ({
    type: 'object',
    nullable: true,
    properties,
    required: Object.keys(properties),
    selfRequired: true,
    ...(description ? { description } : {}),
  }) as ApiPropertyOptions;
