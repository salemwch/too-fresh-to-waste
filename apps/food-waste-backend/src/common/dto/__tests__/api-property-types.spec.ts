/**
 * Every `@ApiProperty` documents a real type, so the OpenAPI spec and the
 * types generated from it (`packages/shared`, `pnpm generate`) say what the
 * API accepts.
 *
 * Without an explicit `type:`, `@nestjs/swagger` falls back to TypeScript's
 * `design:type`, and for any union (`x?: boolean | undefined`, `string | null`,
 * `Foo[] | undefined`) that is `Object`. The spec then says `"type": "object"`
 * with no properties, and the generator turns it into
 * `Record<string, never>`: a boolean the API validates with `@IsBoolean()`
 * becomes impossible to send from a typed client. About 100 fields were like
 * this on 2026-10-22, found only because a regeneration broke the mobile
 * type-check. (The Swagger CLI plugin, which infers these, is banned in this
 * repo: CLAUDE.md Hard Rule 1.)
 *
 * The rule: a property documented as an object must say what is in it -
 * `type: () => SomeDto`, or `additionalProperties` for a free-form map.
 *
 * Reads the metadata the decorators store, for every class in every source
 * file that uses `@ApiProperty`, plus the classes those reference.
 */

import * as fs from 'fs';
import * as path from 'path';

import 'reflect-metadata';

const SRC = path.resolve(__dirname, '../../..');
const PROPERTIES_ARRAY = 'swagger/apiModelPropertiesArray';
const PROPERTIES = 'swagger/apiModelProperties';

type Ctor = abstract new (...args: never[]) => unknown;
type PropertyMetadata = Record<string, unknown> & { type?: unknown; items?: unknown };

const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sourceFiles(full);
    }
    const isSource = entry.name.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(entry.name);
    return isSource && fs.readFileSync(full, 'utf8').includes('@ApiProperty') ? [full] : [];
  });

const hasProperties = (value: unknown): value is Ctor => {
  if (typeof value !== 'function') {
    return false;
  }
  // An arrow function (a lazy `() => Cls`) has no prototype to read.
  const proto = (value as { prototype?: unknown }).prototype;
  return (
    typeof proto === 'object' &&
    proto !== null &&
    Reflect.getMetadata(PROPERTIES_ARRAY, proto) !== undefined
  );
};

/** A class referenced by a property: directly, as `[Cls]` / items, or lazily as `() => Cls`. */
const referencedClass = (type: unknown): Ctor | null => {
  if (hasProperties(type)) {
    return type;
  }
  if (Array.isArray(type)) {
    return referencedClass(type[0]);
  }
  // An arrow function (`() => Cls`) has no `prototype`; a class always has one.
  const lazy = type as (() => unknown) | undefined;
  if (
    typeof lazy === 'function' &&
    !Object.prototype.hasOwnProperty.call(lazy, 'prototype') &&
    lazy.length === 0
  ) {
    try {
      return referencedClass(lazy());
    } catch {
      return null;
    }
  }
  return null;
};

/** True when the schema for this property would be a bare `{ type: 'object' }`. */
const isBareObject = (meta: PropertyMetadata): boolean => {
  const described = [
    'properties',
    'additionalProperties',
    '$ref',
    'oneOf',
    'anyOf',
    'allOf',
    'enum',
  ];
  if (described.some(key => meta[key] !== undefined)) {
    return false;
  }
  if (meta.type === Object || meta.type === 'object') {
    return true;
  }
  // An array whose items are bare objects (`type: 'array'` from `[Object]`).
  if (meta.type === 'array' && meta.items && typeof meta.items === 'object') {
    return isBareObject(meta.items as PropertyMetadata);
  }
  return false;
};

const propertyKeys = (proto: object): Set<string> =>
  new Set((Reflect.getMetadata(PROPERTIES_ARRAY, proto) as string[]).map(k => k.slice(1)));

/**
 * Every decorated class Swagger can reach: each export of a file that uses
 * `@ApiProperty`, then each class a property references (a non-exported
 * nested class is reported under the file of the export that reached it).
 */
const collectClasses = (): Map<Ctor, string> => {
  const found = new Map<Ctor, string>();
  const queue: Array<{ cls: Ctor; file: string }> = [];
  for (const file of sourceFiles(SRC)) {
    const exported = require(file) as Record<string, unknown>;
    for (const value of Object.values(exported)) {
      if (hasProperties(value)) {
        queue.push({ cls: value, file });
      }
    }
  }
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { cls, file } = next;
    if (found.has(cls)) {
      continue;
    }
    found.set(cls, path.relative(SRC, file).split(path.sep).join('/'));
    const proto = cls.prototype as object;
    for (const key of propertyKeys(proto)) {
      const meta = (Reflect.getMetadata(PROPERTIES, proto, key) ?? {}) as PropertyMetadata;
      const nested = referencedClass(meta.type) ?? referencedClass(meta.items);
      if (nested) {
        queue.push({ cls: nested, file });
      }
    }
  }
  return found;
};

const collectViolations = (): string[] => {
  const violations: string[] = [];
  for (const [cls, file] of collectClasses()) {
    const proto = cls.prototype as object;
    for (const key of propertyKeys(proto)) {
      const meta = (Reflect.getMetadata(PROPERTIES, proto, key) ?? {}) as PropertyMetadata;
      if (isBareObject(meta)) {
        violations.push(`${file} ${cls.name}.${key}`);
      }
    }
  }
  return violations.sort();
};

/**
 * OpenAPI 3.0 checks `enum` before `nullable`: a nullable enum whose values
 * do not list `null` refuses the null it documents. `assertFetchContract`
 * failed on a day's `ordersState.block: null` for that reason (2026-12-03),
 * and a client validating against the document would refuse it too.
 */
const collectNullableEnumsWithoutNull = (): string[] => {
  const violations: string[] = [];
  for (const [cls, file] of collectClasses()) {
    const proto = cls.prototype as object;
    for (const key of propertyKeys(proto)) {
      const meta = (Reflect.getMetadata(PROPERTIES, proto, key) ?? {}) as PropertyMetadata;
      const values = meta['enum'];
      if (meta['nullable'] === true && Array.isArray(values) && !values.includes(null)) {
        violations.push(`${file} ${cls.name}.${key}`);
      }
    }
  }
  return violations.sort();
};

/**
 * Swagger keys a schema by class name, so two distinct classes sharing one
 * become a single schema and every `$ref` to either points at whichever was
 * registered first. Two non-exported `QuietHoursDto` classes (notification
 * preferences, engine settings) once typed the engine's `{ start, end }` as
 * the preferences' `{ enabled, startTime, endTime, timezone }` in the
 * generated client types.
 */
const collectNameCollisions = (): string[] => {
  const byName = new Map<string, string[]>();
  for (const [cls, file] of collectClasses()) {
    byName.set(cls.name, [...(byName.get(cls.name) ?? []), file]);
  }
  return [...byName]
    .filter(([, files]) => files.length > 1)
    .map(([name, files]) => `${name}: ${files.sort().join(', ')}`)
    .sort();
};

describe('@ApiProperty types (OpenAPI spec and generated client types)', () => {
  it('reads a meaningful set of classes (the scan itself works)', () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(40);
  });

  it('documents no property as a bare object: every union, array or map declares its type', () => {
    expect(collectViolations()).toEqual([]);
  });

  it('lists null among the values of every nullable enum, so the null it documents is valid', () => {
    expect(collectNullableEnumsWithoutNull()).toEqual([]);
  });

  it('gives every documented class its own name: Swagger merges two classes that share one', () => {
    expect(collectNameCollisions()).toEqual([]);
  });
});
