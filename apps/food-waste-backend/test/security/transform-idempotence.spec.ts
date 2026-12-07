/**
 * Every `@Transform` gives the same answer on its own output, and none turns
 * an absent value into a boolean.
 *
 * A request runs through two ValidationPipes: the global one (`main.ts`) and,
 * on most routes, the route's own (`strictValidation()`). Both transform, so
 * each `@Transform` sees its own output. On 2026-11-02 the admin offer list
 * hid every featured offer: `featured`'s `value === 'true' || value === true`
 * met the `featured: undefined` the first pass left on the instance and
 * answered `false`, which the service read as "featured offers excluded". The
 * public searches' `value === 'true'` turned a real `true` into `false` on the
 * second pass (`isFeatured`, `isVerified`, `acceptsReservations`), inverting
 * the filter. Booleans now go through `@QueryBoolean()`.
 *
 * Reads the transforms class-transformer stores, for every class in every
 * source file that uses `@Transform`, and drives each with the values a query
 * or body can carry.
 */

import * as fs from 'fs';
import * as path from 'path';

import 'reflect-metadata';
import { ArgumentMetadata } from '@nestjs/common';
import { plainToInstance, TransformationType } from 'class-transformer';

import { queryBooleanTransform } from '../../src/common/decorators/query-boolean.decorator';
import { createAppValidationPipe } from '../../src/common/errors/validation-pipe';
import { strictValidation } from '../../src/common/pipes/validation-pipes';
import { AdminOfferQueryDto } from '../../src/admin/dto/admin-offer-query.dto';

const SRC = path.resolve(__dirname, '../../src');

const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sourceFiles(full);
    }
    const isSource = entry.name.endsWith('.ts') && !/\.(spec|test|d)\.ts$/.test(entry.name);
    // `@QueryBoolean()` is a `@Transform` too.
    return isSource && /@Transform\(|@QueryBoolean\(/.test(fs.readFileSync(full, 'utf8'))
      ? [full]
      : [];
  });

type Ctor = new (...args: never[]) => unknown;
type TransformFn = (params: {
  value: unknown;
  key: string;
  obj: Record<string, unknown>;
  type: TransformationType;
  options: object;
}) => unknown;

const classesIn = (file: string): Ctor[] =>
  Object.values(require(file) as Record<string, unknown>).filter(
    (value): value is Ctor => typeof value === 'function' && value.prototype !== undefined,
  );

/** class-transformer keeps every `@Transform` here; it ships no types for this path. */
const storage = (
  require('class-transformer/cjs/storage') as {
    defaultMetadataStorage: {
      _transformMetadatas: Map<Ctor, Map<string, Array<{ transformFn: TransformFn }>>>;
    };
  }
).defaultMetadataStorage;

const transformsOf = (target: Ctor): Array<{ key: string; fn: TransformFn }> =>
  [
    ...(storage._transformMetadatas.get(target) ??
      new Map<string, Array<{ transformFn: TransformFn }>>()),
  ].flatMap(([key, metas]) => metas.map(meta => ({ key, fn: meta.transformFn })));

/** What a query string, a JSON body or an earlier pass can hand a transform. */
const INPUTS: unknown[] = [
  undefined,
  null,
  '',
  'true',
  'false',
  '1',
  '0',
  true,
  false,
  'abc',
  '  Mixed Case  ',
  '5',
  5,
  'a,b',
  ['a', 'b'],
];

const files = sourceFiles(SRC);
const transforms = files.flatMap(file =>
  classesIn(file).flatMap(cls =>
    transformsOf(cls).map(t => ({
      name: `${path.relative(SRC, file)} ${cls.name}.${t.key}`,
      ...t,
    })),
  ),
);

const run = (
  fn: TransformFn,
  key: string,
  value: unknown,
): { ok: true; out: unknown } | { ok: false } => {
  try {
    return {
      ok: true,
      out: fn({
        value,
        key,
        obj: { [key]: value },
        type: TransformationType.PLAIN_TO_CLASS,
        options: {},
      }),
    };
  } catch {
    return { ok: false };
  }
};

describe('every @Transform', () => {
  it('is found (the scan reads the DTOs, not nothing)', () => {
    expect(transforms.length).toBeGreaterThan(20);
    expect(transforms.map(t => t.name)).toEqual(
      expect.arrayContaining([expect.stringContaining('AdminOfferQueryDto.featured')]),
    );
  });

  it.each(transforms.map(t => [t.name, t] as const))(
    '%s gives the same answer on its own output',
    (_, { key, fn }) => {
      for (const input of INPUTS) {
        const first = run(fn, key, input);
        // An input the transform refuses by throwing is refused on the first pass already.
        if (!first.ok) {
          continue;
        }
        const second = run(fn, key, first.out);
        expect({ input, second: second.ok ? second.out : 'threw' }).toEqual({
          input,
          second: first.out,
        });
      }
    },
  );

  it.each(transforms.map(t => [t.name, t] as const))(
    '%s leaves an absent value absent, never a boolean',
    (_, { key, fn }) => {
      const out = run(fn, key, undefined);
      if (out.ok) {
        expect(typeof out.out).not.toBe('boolean');
      }
    },
  );
});

describe("every @QueryBoolean() through both pipes (global, then the route's own)", () => {
  /**
   * Every query boolean, found by the transform `@QueryBoolean()` registers.
   * Listed so that dropping the decorator from a field fails here: the scan
   * above only sees fields that still have a transform.
   */
  const QUERY_BOOLEANS = [
    'admin/dto/admin-analytics.dto.ts GetAnalyticsQueryDto.includeDetails',
    'admin/dto/admin-offer-query.dto.ts AdminOfferQueryDto.featured',
    'establishments/DTO/search-establishments.dto.ts SearchEstablishmentsDto.acceptsReservations',
    'establishments/DTO/search-establishments.dto.ts SearchEstablishmentsDto.isVerified',
    'favorites/dto/favorite.dto.ts FavoritesFilterDto.isActive',
    'inventory/dto/inventory.dto.ts InventoryFiltersDto.expiringSoon',
    'inventory/dto/inventory.dto.ts InventoryFiltersDto.lowStock',
    'moderation/dtos/moderation-log-query.dto.ts ModerationLogQueryDto.isAutomated',
    'notifications/dto/notification-query.dto.ts GetNotificationsQueryDto.unreadOnly',
    'notifications/dto/opt-out.dto.ts OptOutQueryDto.includeAuditLog',
    'notifications/dto/opt-out.dto.ts OptOutQueryDto.includeStats',
    'notifications/dto/opt-out.dto.ts OptOutQueryDto.isOptedOut',
    'offers/DTO/search-offers.dto.ts SearchOffersDto.isFeatured',
  ];

  const queryBooleans = files.flatMap(file =>
    classesIn(file).flatMap(cls =>
      transformsOf(cls)
        .filter(t => t.fn === queryBooleanTransform)
        .map(t => ({
          name: `${path.relative(SRC, file).split(path.sep).join('/')} ${cls.name}.${t.key}`,
          cls,
          key: t.key,
        })),
    ),
  );

  it('finds every query boolean, and only those', () => {
    expect(queryBooleans.map(q => q.name).sort()).toEqual(QUERY_BOOLEANS);
  });

  /** The query through both pipes: the value the route sees, or the fields a 400 names. */
  const twice = async (
    metatype: Ctor,
    key: string,
    query: Record<string, string>,
  ): Promise<{ value: unknown } | { refused: string[] }> => {
    const meta: ArgumentMetadata = { type: 'query', metatype: metatype as new () => unknown };
    try {
      const once = await createAppValidationPipe().transform(query, meta);
      const dto = (await strictValidation().transform(once, meta)) as Record<string, unknown>;
      return { value: dto[key] };
    } catch (error) {
      const body = (error as { getResponse?: () => unknown }).getResponse?.() as
        { errors?: Array<{ field: string }> } | undefined;
      // strictValidation() reports with Nest's own shape: the messages name the field.
      const fields =
        body?.errors?.map(e => e.field) ??
        ((body as { message?: string[] } | undefined)?.message ?? []).map(
          m => m.split(' ')[0] ?? m,
        );
      return { refused: fields };
    }
  };

  it.each(queryBooleans.map(q => [q.name, q] as const))('%s', async (_, { cls, key }) => {
    // Absent is the DTO's own default (`unreadOnly = false`), usually nothing: never a
    // boolean the transform made up.
    const declared = (new (cls as new () => Record<string, unknown>)() as Record<string, unknown>)[
      key
    ];
    expect(await twice(cls, key, {})).toEqual({ value: declared });
    for (const [raw, value] of [
      ['true', true],
      ['1', true],
      ['false', false],
      ['0', false],
    ] as const) {
      expect({ raw, got: await twice(cls, key, { [key]: raw }) }).toEqual({
        raw,
        got: { value },
      });
    }
    // Not read as true or false: refused, so a stray string never reaches the service as truthy.
    for (const raw of ['maybe', 'TRUE', '']) {
      expect({ raw, got: await twice(cls, key, { [key]: raw }) }).toEqual({
        raw,
        got: { refused: expect.arrayContaining([key]) },
      });
    }
  });

  it('plainToInstance alone keeps an absent boolean absent (the first pass is not the fault)', () => {
    expect(plainToInstance(AdminOfferQueryDto, {}).featured).toBeUndefined();
  });
});
