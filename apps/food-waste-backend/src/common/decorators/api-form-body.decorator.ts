import { applyDecorators, type Type } from '@nestjs/common';
import {
  ApiConsumes,
  ApiExtension,
  ApiExtraModels,
  getSchemaPath,
  type OpenAPIObject,
} from '@nestjs/swagger';

/** Names, on an operation, the schema of its form body until `applyFormBodies` places it. */
const FORM_BODY_EXTENSION = 'x-form-body';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

/**
 * A route that takes its body as JSON (the `@Body()` DTO) or as a form with
 * files (`form`: the same fields plus the files). `@ApiBody` cannot say
 * this: Nest puts its one schema under every content type, so the JSON body
 * would list the files too. This marks the operation, and
 * `applyFormBodies` gives `multipart/form-data` its own schema once the
 * document is built.
 */
export function ApiFormBody(form: Type<unknown>): MethodDecorator {
  return applyDecorators(
    ApiConsumes('application/json', 'multipart/form-data'),
    ApiExtraModels(form),
    ApiExtension(FORM_BODY_EXTENSION, getSchemaPath(form)),
  );
}

/**
 * Places each `ApiFormBody` form schema under its operation's
 * `multipart/form-data` body, and removes the mark. Run on every document
 * built (`main.ts`, `test/helpers/openapi-document.ts`), so the served
 * document and `packages/shared/openapi.json` agree.
 */
export function applyFormBodies(document: OpenAPIObject): OpenAPIObject {
  for (const item of Object.values(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method] as
        | (Record<string, unknown> & {
            requestBody?: { content?: Record<string, { schema?: unknown }> };
          })
        | undefined;
      const form = operation?.[FORM_BODY_EXTENSION];
      if (operation === undefined || typeof form !== 'string') {
        continue;
      }
      delete operation[FORM_BODY_EXTENSION];
      const content = operation.requestBody?.content;
      if (content?.['multipart/form-data'] !== undefined) {
        content['multipart/form-data'] = { schema: { $ref: form } };
      }
    }
  }
  return document;
}
