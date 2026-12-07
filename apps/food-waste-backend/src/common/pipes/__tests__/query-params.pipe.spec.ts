/**
 * The query parameter readers: each rule on its own, then the decorators over
 * real HTTP through the production filter and global ValidationPipe, which is
 * where a plain `@Query` typed `number` turned `''` into 0 and `'abc'` into
 * NaN before any pipe of the route saw it.
 */

import { BadRequestException, Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AR } from '../../errors/catalog/ar';
import { EN } from '../../errors/catalog/en';
import { FR } from '../../errors/catalog/fr';
import { createAppValidationPipe } from '../../errors/validation-pipe';
import { AllExceptionsFilter } from '../../filters/all-exceptions.filter';
import { buildOpenApiDocument } from '../../../../test/helpers/openapi-document';
import {
  DaysQuery,
  IsoDatePipe,
  IsoDateQuery,
  LimitQuery,
  MAX_DAYS,
  MAX_PAGE,
  OneOfPipe,
  OneOfQuery,
  PageQuery,
  QueryIntegerPipe,
} from '../query-params.pipe';

const codeOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { code?: unknown }).code;
  }
  return 'no error';
};

describe('QueryIntegerPipe', () => {
  const clamp = new QueryIntegerPipe({
    defaultValue: 20,
    max: 100,
    aboveMax: 'clamp',
    code: 'INVALID_PAGINATION',
  });
  const refuse = new QueryIntegerPipe({
    defaultValue: 30,
    max: 365,
    aboveMax: 'refuse',
    code: 'DAYS_OUT_OF_RANGE',
  });

  it('gives the default when the parameter is absent', () => {
    expect(clamp.transform(undefined)).toBe(20);
    expect(refuse.transform(undefined)).toBe(30);
  });

  it.each([
    ['1', 1],
    ['7', 7],
    ['007', 7],
    ['100', 100],
  ])('reads %j as %d', (raw, value) => {
    expect(clamp.transform(raw)).toBe(value);
  });

  it.each([['101'], ['1000'], ['9'.repeat(400)]])('clamps %j to the maximum', raw => {
    expect(clamp.transform(raw)).toBe(100);
  });

  it('accepts the maximum of a refusing rule and refuses one more', () => {
    expect(refuse.transform('365')).toBe(365);
    expect(codeOf(() => refuse.transform('366'))).toBe('DAYS_OUT_OF_RANGE');
  });

  it.each([
    [''],
    ['0'],
    ['00'],
    ['-1'],
    ['+1'],
    ['1.5'],
    ['1.0'],
    ['1e2'],
    ['0x10'],
    [' 2'],
    ['2 '],
    ['abc'],
    ['NaN'],
    ['Infinity'],
    [['1', '2']],
    [5],
    [null],
    [{ $gt: '' }],
  ])('refuses %j with the rule code', raw => {
    expect(codeOf(() => clamp.transform(raw))).toBe('INVALID_PAGINATION');
    expect(codeOf(() => refuse.transform(raw))).toBe('DAYS_OUT_OF_RANGE');
  });
});

describe('OneOfPipe', () => {
  const pipe = new OneOfPipe(['createdAt', 'level'] as const);

  it.each([[undefined], ['']])('treats %j as not given', raw => {
    expect(pipe.transform(raw)).toBeUndefined();
  });

  it('passes an allowed value through', () => {
    expect(pipe.transform('level')).toBe('level');
  });

  it.each([['$where'], ['createdAt.x'], ['LEVEL'], [['level']], [{ $ne: 1 }], [1]])(
    'refuses %j with VALIDATION_ENUM',
    raw => {
      expect(codeOf(() => pipe.transform(raw))).toBe('VALIDATION_ENUM');
    },
  );
});

describe('IsoDatePipe', () => {
  const pipe = new IsoDatePipe();

  it.each([[undefined], ['']])('treats %j as not given', raw => {
    expect(pipe.transform(raw)).toBeUndefined();
  });

  it.each([
    ['2026-12-07', '2026-12-07T00:00:00.000Z'],
    ['2026-12-07T10:30:00Z', '2026-12-07T10:30:00.000Z'],
    ['2026-12-07T10:30:00+01:00', '2026-12-07T09:30:00.000Z'],
  ])('reads %j', (raw, iso) => {
    expect(pipe.transform(raw)?.toISOString()).toBe(iso);
  });

  it.each([
    ['yesterday'],
    ['2026-02-30'], // new Date takes it as 2 March
    ['2026-W01'], // ISO 8601, but new Date cannot read it
    ['20261207'], // likewise
    ['12/07/2026'],
    [['2026-12-07', '2026-12-08']],
    [1733529600000],
  ])('refuses %j with INVALID_DATE', raw => {
    expect(codeOf(() => pipe.transform(raw))).toBe('INVALID_DATE');
  });
});

const SORT_KEYS = ['createdAt', 'level'] as const;

@Controller('probe')
class ProbeController {
  @Get('list')
  list(@PageQuery() page: number, @LimitQuery({ default: 20, max: 50 }) limit: number) {
    return { page, limit };
  }

  @Get('days')
  days(@DaysQuery({ default: 30 }) days: number) {
    return { days };
  }

  @Get('sorted')
  sorted(@OneOfQuery('sortBy', SORT_KEYS) sortBy?: (typeof SORT_KEYS)[number]) {
    return { sortBy: sortBy ?? null };
  }

  @Get('since')
  since(@IsoDateQuery('since') since?: Date) {
    return { since: since?.toISOString() ?? null };
  }
}

describe('query parameter decorators over HTTP', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ProbeController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  const get = async (path: string, lang?: string) => {
    const res = await fetch(base + path, { headers: lang ? { 'Accept-Language': lang } : {} });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  it.each([
    ['', { page: 1, limit: 20 }],
    ['?page=2&limit=5', { page: 2, limit: 5 }],
    ['?limit=50', { page: 1, limit: 50 }],
    ['?limit=51', { page: 1, limit: 50 }],
    [`?page=${MAX_PAGE}`, { page: MAX_PAGE, limit: 20 }],
    // The simple parser keeps `page[$gt]` as its own key: no page was given.
    ['?page[$gt]=0', { page: 1, limit: 20 }],
  ])('reads %j as %j', async (query, expected) => {
    const { status, json } = await get(`/probe/list${query}`);

    expect(status).toBe(200);
    expect(json).toEqual(expected);
  });

  it.each([
    ['?page=0'],
    ['?page=-1'],
    ['?page=1.5'],
    [`?page=${MAX_PAGE + 2}`],
    ['?page=1&page=2'],
    ['?page='],
    ['?limit='],
    ['?limit=0'],
    ['?limit=abc'],
    ['?limit=1e1'],
  ])('answers %j with 400 INVALID_PAGINATION', async query => {
    const { status, json } = await get(`/probe/list${query}`);

    expect(status).toBe(400);
    expect(json).toMatchObject({ code: 'INVALID_PAGINATION', message: EN.INVALID_PAGINATION });
  });

  it.each([
    ['fr', FR.INVALID_PAGINATION],
    ['ar', AR.INVALID_PAGINATION],
  ])("says so in the caller's language (%s)", async (lang, message) => {
    const { json } = await get('/probe/list?limit=abc', lang);

    expect(json).toMatchObject({ code: 'INVALID_PAGINATION', message });
  });

  it('reads days within 1 to 365 and refuses the rest', async () => {
    // Literal: the DAYS_OUT_OF_RANGE copy names 365 in three languages.
    expect(MAX_DAYS).toBe(365);
    expect((await get('/probe/days')).json).toEqual({ days: 30 });
    expect((await get('/probe/days?days=365')).json).toEqual({ days: 365 });
    const refused = await get('/probe/days?days=366');
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({
      code: 'DAYS_OUT_OF_RANGE',
      message: EN.DAYS_OUT_OF_RANGE,
    });
  });

  it('passes an allowed sort key and refuses any other', async () => {
    expect((await get('/probe/sorted?sortBy=level')).json).toEqual({ sortBy: 'level' });
    expect((await get('/probe/sorted')).json).toEqual({ sortBy: null });
    const refused = await get('/probe/sorted?sortBy=%24where');
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: 'VALIDATION_ENUM' });
  });

  it('reads an ISO date and refuses an unreadable one', async () => {
    expect((await get('/probe/since?since=2026-12-07')).json).toEqual({
      since: '2026-12-07T00:00:00.000Z',
    });
    const refused = await get('/probe/since?since=2026-W01');
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: 'INVALID_DATE' });
  });
});

describe('query parameter decorators in OpenAPI', () => {
  it('documents each parameter as optional, with its type, range and default', async () => {
    const document = await buildOpenApiDocument([ProbeController] as never);
    const parameters = (suffix: string) => {
      const key = Object.keys(document.paths).find(path => path.endsWith(suffix));
      return ((key ? document.paths[key]?.get?.parameters : undefined) ?? []) as unknown as Array<
        Record<string, unknown>
      >;
    };

    expect(parameters('/probe/list')).toHaveLength(2);
    expect(parameters('/probe/list')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'page',
          in: 'query',
          required: false,
          schema: { type: 'integer', minimum: 1, default: 1 },
          description: 'Page number, from 1.',
        }),
        expect.objectContaining({
          name: 'limit',
          in: 'query',
          required: false,
          schema: { type: 'integer', minimum: 1, default: 20 },
          description: expect.stringContaining('Above 50, 50 are returned'),
        }),
      ]),
    );
    expect(parameters('/probe/days')).toEqual([
      expect.objectContaining({
        name: 'days',
        required: false,
        schema: { type: 'integer', minimum: 1, maximum: 365, default: 30 },
        description: 'Number of days, from 1 to 365.',
      }),
    ]);
    expect(parameters('/probe/sorted')).toEqual([
      expect.objectContaining({
        name: 'sortBy',
        required: false,
        schema: expect.objectContaining({ enum: ['createdAt', 'level'] }),
      }),
    ]);
    expect(parameters('/probe/since')).toEqual([
      expect.objectContaining({
        name: 'since',
        required: false,
        schema: { type: 'string', format: 'date-time' },
        description: 'ISO 8601 date or date-time.',
      }),
    ]);
  });
});
