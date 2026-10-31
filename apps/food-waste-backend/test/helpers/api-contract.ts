/**
 * API contract check for integration specs: a real HTTP response is held to
 * the response schema the API publishes in `packages/shared/openapi.json`.
 *
 * Why it exists: the response envelope shape had no automated proof
 * (`.claude/rules/registration-chains.md`). `/offers/expiring` shipped
 * double-wrapped (`data: { data, total }`) and a web call site cast the
 * wrapper to an array: `.map is not a function` in production, every test
 * green. Here the body a spec actually received is validated, so a second
 * wrap, a dropped required field or a wrong type fails the spec that saw it.
 *
 * What a body is held to (see docs/decisions/0001-api-contract-check.md):
 * - the envelope `TransformInterceptor` writes - `status` (equal to the HTTP
 *   status), `data`, `timestamp`, optional `message` / `meta`, nothing else;
 * - `data` against the documented `application/json` schema for that method,
 *   path and status. A documented response with no body schema means "no
 *   payload": `data` must then be `null`.
 *
 * Only 2xx replies are checked: error bodies come from AllExceptionsFilter and
 * the document does not describe them.
 *
 * It fails, never skips, when the document has no such operation, no such
 * status, or a body schema in another media type: an undocumented response
 * is a gap to fix in the `@ApiResponse` decorators, not a pass.
 *
 * Dialect: OpenAPI 3.0 schema objects on Ajv's draft-07 core, strict mode, with
 * the OpenAPI additions Ajv documents (https://ajv.js.org/json-schema.html
 * "OpenAPI support"): `nullable` natively, `discriminator` by option, and
 * `example` / `xml` / `externalDocs` / `x-*` registered as annotation-only
 * keywords (https://ajv.js.org/strict-mode.html "Prohibit ignored keywords").
 * OpenAPI formats (`int32`, `int64`, `float`, `double`, `byte`, `binary`,
 * `password`) come from ajv-formats. `$ref`s keep their document-relative
 * `#/components/...` form: the document is registered once under its own id.
 */
import { readFileSync } from 'node:fs';

import Ajv, { type ErrorObject, type SchemaObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * What a spec saw: the path as it called it (no `/api/v1`), and the parsed
 * body (`undefined` when the response had none).
 */
export interface ContractReply {
  method: HttpMethod;
  path: string;
  status: number;
  body: unknown;
}

interface OpenApiMediaType {
  schema?: SchemaObject;
}
interface OpenApiResponse {
  description?: string;
  content?: Record<string, OpenApiMediaType>;
}
interface OpenApiOperation {
  responses?: Record<string, OpenApiResponse>;
}
export interface OpenApiDocument {
  openapi: string;
  paths: Record<string, Partial<Record<Lowercase<HttpMethod>, OpenApiOperation>>>;
  components?: { schemas?: Record<string, SchemaObject> };
}

/**
 * The URI prefix `main.ts` adds (`enableVersioning`, prefix `api/v`, default
 * version 1). Test apps are built without it, so a spec calls `/offers/...`
 * while the document lists `/api/v1/offers/...`.
 */
export const API_VERSION_PREFIX = '/api/v1';

const DOCUMENT_ID = 'openapi.json';
const JSON_MEDIA_TYPE = 'application/json';
const NO_CONTENT = 204;

/** OpenAPI 3.0 keywords that annotate and never validate. */
const OPENAPI_ANNOTATION_KEYWORDS = ['example', 'xml', 'externalDocs'] as const;

/** The document's top-level sections a `$ref` may point into. */
const DOCUMENT_SECTIONS = ['components', 'paths'] as const;

/** `TransformInterceptor`'s envelope; `data` is checked separately. */
const ENVELOPE_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['status', 'data', 'timestamp'],
  properties: {
    status: { type: 'integer' },
    message: { type: 'string' },
    data: {},
    meta: { type: 'object' },
    timestamp: { type: 'string', format: 'date-time' },
  },
  additionalProperties: false,
};

/** Every `x-*` key used anywhere in the document (vendor extensions). */
function collectExtensionKeywords(node: unknown, found: Set<string>): Set<string> {
  if (Array.isArray(node)) {
    node.forEach(item => collectExtensionKeywords(item, found));
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('x-')) {
        found.add(key);
      }
      collectExtensionKeywords(value, found);
    }
  }
  return found;
}

/** RFC 6901: `~` then `/` are escaped inside a JSON Pointer segment. */
function pointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function formatErrors(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map(
      e =>
        `  - ${e.instancePath || '(root)'} ${e.message ?? e.keyword} ${JSON.stringify(e.params)}`,
    )
    .join('\n');
}

function excerpt(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 600 ? `${text.slice(0, 600)}...` : text;
}

export class ApiContractError extends Error {
  override name = 'ApiContractError';
}

export interface ContractChecker {
  assert(reply: ContractReply): void;
}

/**
 * Matches a called path to a documented template, under `/api/v1` first and
 * then as called (a version-neutral route such as `/health` has no prefix, and
 * a spec may pass the prefixed path itself). A literal segment beats one with a
 * `{param}`, so `/offers/expiring` resolves to its own entry and not to
 * `/offers/{id}`; two equally specific matches are an error, never a guess.
 */
function resolveTemplate(document: OpenApiDocument, calledPath: string): string | undefined {
  const pathOnly = (calledPath.split('?')[0] ?? calledPath).replace(/\/+$/, '');
  return (
    matchTemplate(document, `${API_VERSION_PREFIX}${pathOnly}`) ?? matchTemplate(document, pathOnly)
  );
}

const TEMPLATE_PARAM = /(\{[^}]+\})/;

/** One template segment as a regex: `{param}` is one or more non-`/` characters. */
function segmentPattern(segment: string): RegExp {
  const source = segment
    .split(TEMPLATE_PARAM)
    .map(piece =>
      TEMPLATE_PARAM.test(piece) ? '[^/]+' : piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${source}$`);
}

function matchTemplate(document: OpenApiDocument, path: string): string | undefined {
  const called = path.split('/');
  const matches = Object.keys(document.paths).flatMap(template => {
    const parts = template.split('/');
    const fits =
      parts.length === called.length &&
      parts.every((part, i) => segmentPattern(part).test(called[i] ?? ''));
    return fits ? [{ template, literals: parts.filter(p => !TEMPLATE_PARAM.test(p)).length }] : [];
  });
  const most = Math.max(...matches.map(m => m.literals));
  const best = matches.filter(m => m.literals === most);
  if (best.length > 1) {
    throw new ApiContractError(`${path} matches more than one documented path equally`);
  }
  return best[0]?.template;
}

/** OpenAPI response keys: the exact code, then its range (`2XX`), then `default`. */
function resolveResponse(
  operation: OpenApiOperation,
  status: number,
): { key: string; response: OpenApiResponse } | undefined {
  const responses = operation.responses ?? {};
  for (const key of [String(status), `${String(status)[0]}XX`, 'default']) {
    const response = responses[key];
    if (response !== undefined) {
      return { key, response };
    }
  }
  return undefined;
}

export function createContractChecker(document: OpenApiDocument): ContractChecker {
  const ajv = new Ajv({ strict: true, allErrors: true, discriminator: true });
  addFormats(ajv);
  ajv.addVocabulary([
    ...OPENAPI_ANNOTATION_KEYWORDS,
    ...DOCUMENT_SECTIONS,
    ...collectExtensionKeywords(document, new Set()),
  ]);
  ajv.addSchema(
    { $id: DOCUMENT_ID, components: document.components ?? {}, paths: document.paths },
    DOCUMENT_ID,
  );
  const envelope = ajv.compile(ENVELOPE_SCHEMA);
  const compiled = new Map<string, ValidateFunction>();

  const bodyValidator = (pointer: string): ValidateFunction => {
    let validate = compiled.get(pointer);
    if (validate === undefined) {
      validate = ajv.compile({ $ref: `${DOCUMENT_ID}#${pointer}` });
      compiled.set(pointer, validate);
    }
    return validate;
  };

  return {
    assert({ method, path, status, body }: ContractReply): void {
      const where = `${method} ${path} -> ${status}`;
      // Error bodies are AllExceptionsFilter's, which openapi.json does not
      // describe; the spec's own status and code assertions hold those.
      if (!isSuccess(status)) {
        return;
      }

      const template = resolveTemplate(document, path);
      const verb = method.toLowerCase() as Lowercase<HttpMethod>;
      const operation = template === undefined ? undefined : document.paths[template]?.[verb];
      if (template === undefined || operation === undefined) {
        throw new ApiContractError(`${where}: no documented operation in openapi.json`);
      }

      const resolved = resolveResponse(operation, status);
      if (resolved === undefined) {
        throw new ApiContractError(
          `${where}: status ${status} is not documented for ${method} ${template} ` +
            `(documented: ${Object.keys(operation.responses ?? {}).join(', ') || 'none'})`,
        );
      }

      // 204 carries no body at all (RFC 9110 15.3.5), so no envelope either.
      if (status === NO_CONTENT) {
        if (body !== undefined) {
          throw new ApiContractError(`${where}: a 204 has a body: ${excerpt(body)}`);
        }
        if (resolved.response.content !== undefined) {
          throw new ApiContractError(`${where}: ${template} documents a body for a 204`);
        }
        return;
      }

      if (!envelope(body)) {
        throw new ApiContractError(
          `${where}: not the response envelope\n${formatErrors(envelope.errors)}\n` +
            `body: ${excerpt(body)}`,
        );
      }
      const { status: envelopeStatus, data } = body as { status: number; data: unknown };
      if (envelopeStatus !== status) {
        throw new ApiContractError(`${where}: envelope says status ${envelopeStatus}`);
      }

      const content = resolved.response.content;
      if (content === undefined) {
        if (data !== null) {
          throw new ApiContractError(
            `${where}: ${template} documents no body for ${resolved.key}, but data is ` +
              `${excerpt(data)}. Document it with @ApiResponse({ type }).`,
          );
        }
        return;
      }
      if (content[JSON_MEDIA_TYPE]?.schema === undefined) {
        throw new ApiContractError(
          `${where}: ${template} ${resolved.key} has no ${JSON_MEDIA_TYPE} schema ` +
            `(media types: ${Object.keys(content).join(', ') || 'none'})`,
        );
      }

      const pointer = [
        'paths',
        template,
        verb,
        'responses',
        resolved.key,
        'content',
        JSON_MEDIA_TYPE,
        'schema',
      ]
        .map(pointerSegment)
        .join('/');
      const validate = bodyValidator(`/${pointer}`);
      if (!validate(data)) {
        throw new ApiContractError(
          `${where}: data does not match the documented schema for ${template}\n` +
            `${formatErrors(validate.errors)}\ndata: ${excerpt(data)}`,
        );
      }
    },
  };
}

let shared: ContractChecker | undefined;

/** The published document, read once per test file. */
function sharedChecker(): ContractChecker {
  if (shared === undefined) {
    const file = require.resolve('@foodwaste/shared/openapi.json');
    shared = createContractChecker(JSON.parse(readFileSync(file, 'utf8')) as OpenApiDocument);
  }
  return shared;
}

/**
 * Throws `ApiContractError` unless a 2xx response matches
 * `packages/shared/openapi.json`. Call it on every reply a spec gets: a non-2xx
 * one is left to the spec, because error bodies are not in the document.
 */
export function assertResponseContract(reply: ContractReply): void {
  sharedChecker().assert(reply);
}

/**
 * `assertResponseContract` for a fetch `Response` the spec still has to read:
 * the check reads a clone, so the caller's body stays unread.
 */
export async function assertFetchContract(
  method: HttpMethod,
  path: string,
  res: Response,
): Promise<void> {
  const text = await res.clone().text();
  let body: unknown = text === '' ? undefined : text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: the raw text fails the envelope check on a 2xx, saying so.
  }
  assertResponseContract({ method, path, status: res.status, body });
}
