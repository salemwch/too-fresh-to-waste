/**
 * Every success example in the API docs is what a client receives.
 *
 * The global `TransformInterceptor` wraps whatever a handler returns in the
 * envelope `{ status, message?, data, meta?, timestamp }`, so an example
 * showing the handler's own return value (`{ success: true, ... }`, or the
 * bare payload) documents a response the API never sends. On 2026-10-25, 18
 * of the 19 success examples did; client code written from them reads
 * `response.success`, which is always undefined.
 *
 * The rule, checked against the interceptor itself rather than a copy of its
 * keys: give the interceptor the example's own `message`, `data` and `meta`
 * and it must answer the example, `timestamp` aside (an ISO date), with
 * `status` equal to the documented code.
 *
 * Reads the metadata `@ApiResponse` stores, on every controller class and
 * handler in every `*.controller.ts` source file. A handler that writes its
 * own response (`@Res()` without `passthrough`) skips the interceptor, so
 * its examples are left as written.
 */

import * as fs from 'fs';
import * as path from 'path';

import type { CallHandler, ExecutionContext } from '@nestjs/common';
// Metadata keys of @nestjs/swagger and @nestjs/common (not exported from their entry points).
const API_RESPONSE = 'swagger/apiResponse';
const ROUTE_ARGS = '__routeArguments__';
const RESPONSE_PASSTHROUGH = '__responsePassthrough__';
/** `RouteParamtypes.RESPONSE`: route argument keys are `<paramtype>:<index>`. */
const RESPONSE_PARAM = '1:';
import { lastValueFrom, of } from 'rxjs';

import 'reflect-metadata';

import { TransformInterceptor } from '../transFormInterceptor';

const SRC = path.resolve(__dirname, '../../..');

type Json = Record<string, unknown>;
interface DocumentedResponse {
  example?: unknown;
  schema?: { example?: unknown };
}

const controllerFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'node_modules'
        ? []
        : controllerFiles(full);
    }
    return entry.name.endsWith('.controller.ts') ? [full] : [];
  });

/** Whether a handler sends its own response (`@Res()` without `passthrough`). */
function writesOwnResponse(controller: object, key: string): boolean {
  const args = (Reflect.getMetadata(ROUTE_ARGS, controller, key) ?? {}) as Record<string, unknown>;
  const takesResponse = Object.keys(args).some(arg => arg.startsWith(RESPONSE_PARAM));
  return takesResponse && Reflect.getMetadata(RESPONSE_PASSTHROUGH, controller, key) !== true;
}

interface LoadedController {
  file: string;
  controller: object;
}

/** Every class a controller file exports, by name, with the file it came from. */
function loadControllers(): Map<string, LoadedController> {
  const controllers = new Map<string, LoadedController>();
  for (const file of controllerFiles(SRC)) {
    const exported = require(file) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exported)) {
      if (typeof value === 'function') {
        const relative = path.relative(SRC, file).replace(/\\/g, '/');
        controllers.set(name, { file: relative, controller: value });
      }
    }
  }
  return controllers;
}

/** `[where, status code, example]` for every success response that shows one. */
function successExamples(controllers: Map<string, LoadedController>): [string, number, unknown][] {
  const found: [string, number, unknown][] = [];
  const collect = (where: string, target: object): void => {
    const responses = Reflect.getMetadata(API_RESPONSE, target) as
      Record<string, DocumentedResponse> | undefined;
    for (const [code, response] of Object.entries(responses ?? {})) {
      const status = Number(code);
      const example = response.example ?? response.schema?.example;
      if (status >= 200 && status < 300 && example !== undefined) {
        found.push([where, status, example]);
      }
    }
  };

  for (const [name, { file, controller }] of controllers) {
    const where = `${file} ${name}`;
    collect(where, controller);
    const proto = (controller as { prototype?: object }).prototype;
    for (const key of proto ? Object.getOwnPropertyNames(proto) : []) {
      const handler = proto
        ? (Object.getOwnPropertyDescriptor(proto, key)?.value as unknown)
        : null;
      if (
        key !== 'constructor' &&
        typeof handler === 'function' &&
        !writesOwnResponse(controller, key)
      ) {
        collect(`${where}.${key}`, handler);
      }
    }
  }
  return found;
}

/** What the interceptor sends for a handler that returned `returned`, with HTTP `status`. */
async function enveloped(returned: unknown, status: number): Promise<Json> {
  const context = {
    switchToHttp: () => ({ getResponse: () => ({ statusCode: status }) }),
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => of(returned) };
  const sent = await lastValueFrom(new TransformInterceptor().intercept(context, next));
  return sent as unknown as Json;
}

const CONTROLLERS = loadControllers();
const EXAMPLES = successExamples(CONTROLLERS);

/** A controller class the scan loaded, by name. */
function controllerNamed(name: string): object {
  const found = CONTROLLERS.get(name);
  if (!found) {
    throw new Error(`no controller ${name}`);
  }
  return found.controller;
}

describe('API docs: every success example is the envelope a client receives', () => {
  it('finds the examples (the scan reads the decorators at all)', () => {
    // 19 on 2026-10-25. A scan that found none would pass every rule below.
    // 18 since 2026-11-11: DELETE /auth/me documents its body with a response
    // DTO (AccountDeletedResponseDto, held to real responses by its HTTP spec's
    // contract check) instead of a hand-written example.
    // 17 since 2026-12-02: POST /offers likewise (CreatedOfferDto, held by
    // offer-create-publish.integration.spec.ts).
    // 16 since 2026-12-04: PATCH /establishments/:id likewise (MyEstablishmentDto,
    // held by establishment-write-oracle.integration.spec.ts).
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(16);
  });

  it('tells a handler that sends its own response from one the interceptor wraps', () => {
    // Pins the Nest metadata keys the exemption reads: renamed, every
    // `@Res()` route would be exempt, or none.
    const users = controllerNamed('UsersController');
    expect({
      ownResponse: writesOwnResponse(users, 'getProfile'),
      passthrough: writesOwnResponse(controllerNamed('AuthController'), 'login'),
      noResponse: writesOwnResponse(users, 'getLocationPreferences'),
    }).toEqual({ ownResponse: true, passthrough: false, noResponse: false });
  });

  it.each(EXAMPLES)('%s (%i)', async (_where, status, example) => {
    // An object with the envelope keys (`data` may be null), not a bare array or value.
    expect(Object.keys(Object(example))).toEqual(
      expect.arrayContaining(['status', 'data', 'timestamp']),
    );
    const shown = example as Json;

    const returned = {
      ...('message' in shown ? { message: shown['message'] } : {}),
      data: shown['data'],
      ...('meta' in shown ? { meta: shown['meta'] } : {}),
    };
    const sent = await enveloped(returned, status);

    expect({ ...sent, timestamp: shown['timestamp'] }).toEqual(shown);
    expect(Number.isNaN(Date.parse(String(shown['timestamp'])))).toBe(false);
  });
});
