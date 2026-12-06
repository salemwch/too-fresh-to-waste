/**
 * The OpenAPI document as the running app builds it, from the given
 * controllers and with no database (`main.ts`: URI versioning under `api/v`,
 * default version 1), and the one committed in `packages/shared/openapi.json`.
 *
 * The HTTP specs hold response bodies to the committed document, not to the
 * decorators, so a decorator that drifted stayed green until the next
 * `pnpm generate`. A spec that compares the two here fails at once.
 */
import { readFileSync } from 'node:fs';

import {
  VersioningType,
  type DynamicModule,
  type ForwardReference,
  type Type,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { applyFormBodies } from '../../src/common/decorators/api-form-body.decorator';

// Resolved through the workspace package, as `api-contract.ts` does: a path
// counted up from `__dirname` points elsewhere from a copy of the sources
// (StrykerJS runs them from `.stryker-tmp`).
const OPENAPI = require.resolve('@foodwaste/shared/openapi.json');

/**
 * A stand-in for any dependency: every property is itself, and so is every
 * call, so a constructor that reads its configuration (`config.get(...)`)
 * gets a value without a real service. As a primitive it is an empty string;
 * it has no `then`, so a constructor awaiting it does not hang.
 */
const STUB: unknown = new Proxy(
  function stub(): unknown {
    return undefined;
  },
  {
    get: (_target, key) =>
      key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : STUB,
    apply: () => STUB,
    construct: () => STUB as object,
  },
);

/** Every dependency of the controllers is a stub (`STUB`): only their decorators are read. */
export async function buildOpenApiDocument(controllers: Type<unknown>[]): Promise<OpenAPIObject> {
  const moduleRef = await Test.createTestingModule({ controllers })
    .useMocker(() => STUB)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1', prefix: 'api/v' });
  const document = applyFormBodies(
    SwaggerModule.createDocument(app, new DocumentBuilder().build()),
  );
  await app.close();
  return document;
}

export function committedOpenApiDocument(): OpenAPIObject {
  return JSON.parse(readFileSync(OPENAPI, 'utf8')) as OpenAPIObject;
}

/** A module as `imports` lists it: a class, a dynamic module (maybe awaited), or a forward reference. */
type ModuleEntry = Type<unknown> | DynamicModule | Promise<DynamicModule> | ForwardReference;

/**
 * Every controller a module graph serves: the root's and each imported
 * module's, static (`@Module({ controllers })`) and dynamic
 * (`forRoot()`'s `controllers`), each once. For AppModule it is the API the
 * app mounts, so a document built from it is the one `main.ts` serves.
 */
export async function controllersOf(root: ModuleEntry): Promise<Type<unknown>[]> {
  const seen = new Set<unknown>();
  const found = new Set<Type<unknown>>();
  const visit = async (entry: ModuleEntry | undefined): Promise<void> => {
    const awaited = await entry;
    const module =
      awaited && 'forwardRef' in awaited ? (awaited.forwardRef() as ModuleEntry) : awaited;
    if (!module || seen.has(module)) {
      return;
    }
    seen.add(module);
    const dynamic = 'module' in module ? (module as DynamicModule) : undefined;
    const type = dynamic ? dynamic.module : (module as Type<unknown>);
    const read = <T>(key: string): T[] => (Reflect.getMetadata(key, type) as T[] | undefined) ?? [];
    for (const controller of [
      ...read<Type<unknown>>(MODULE_METADATA.CONTROLLERS),
      ...(dynamic?.controllers ?? []),
    ]) {
      found.add(controller);
    }
    for (const imported of [
      ...read<ModuleEntry>(MODULE_METADATA.IMPORTS),
      ...((dynamic?.imports ?? []) as ModuleEntry[]),
    ]) {
      await visit(imported);
    }
  };
  await visit(root);
  return [...found];
}
