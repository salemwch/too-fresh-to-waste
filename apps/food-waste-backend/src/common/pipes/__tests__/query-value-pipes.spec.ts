/**
 * `@QueryNumber` and `@QueryList`, through the app's global pipe, filter and
 * Express settings (the `simple` query parser), over real HTTP. No database:
 * the routes behind them are covered by
 * `geolocation/__tests__/proximity-search-query.integration.spec.ts`.
 */
import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { createAppValidationPipe } from '../../errors/validation-pipe';
import { AllExceptionsFilter } from '../../filters/all-exceptions.filter';
import { applyExpressSettings } from '../../utils/express-settings.util';
import { normalizeQueryList, QueryList, QueryNumber } from '../query-params.pipe';

const COLOURS = ['red', 'green', 'blue'] as const;
type Colour = (typeof COLOURS)[number];

@Controller('probe')
class ProbeController {
  @Get('required')
  required(@QueryNumber('n', { min: 10, max: 20 }) n: number): { n: number } {
    return { n };
  }

  @Get('whole')
  whole(@QueryNumber('n', { min: 1, max: 5, integer: true, default: 3 }) n: number): {
    n: number;
  } {
    return { n };
  }

  /** Typed `string`: the pipe reads the raw text whatever the parameter's type. */
  @Get('text')
  text(@QueryNumber('n', { min: -1, max: 1 }) n: string): { n: string } {
    return { n };
  }

  @Get('list')
  list(@QueryList('c', COLOURS) c?: Colour[]): { c: Colour[] | null } {
    return { c: c ?? null };
  }
}

type Json = Record<string, unknown>;

describe('query value pipes (HTTP)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ProbeController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyExpressSettings(app.getHttpAdapter().getInstance());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  const call = async (path: string): Promise<{ status: number; json: Json }> => {
    const res = await fetch(base + path, { headers: { 'Accept-Language': 'en' } });
    return { status: res.status, json: (await res.json()) as Json };
  };

  describe('QueryNumber', () => {
    it.each([
      ['/probe/required?n=10', 10],
      ['/probe/required?n=20', 20],
      ['/probe/required?n=15.5', 15.5],
      ['/probe/required?n=1e1', 10],
      ['/probe/whole', 3],
      ['/probe/whole?n=1', 1],
      ['/probe/whole?n=5', 5],
    ])('%s gives %s', async (path, n) => {
      const { status, json } = await call(path);

      expect(status).toBe(200);
      expect(json).toEqual({ n });
    });

    it.each([
      ['/probe/required', 'VALIDATION_REQUIRED', undefined, 'This field is required.'],
      ['/probe/required?n=abc', 'VALIDATION_NUMBER', undefined, 'Enter a number.'],
      ['/probe/required?n=Infinity', 'VALIDATION_NUMBER', undefined, undefined],
      ['/probe/required?n=-Infinity', 'VALIDATION_NUMBER', undefined, undefined],
      ['/probe/required?n=10&n=11', 'VALIDATION_NUMBER', undefined, undefined],
      ['/probe/required?n=9.99', 'VALIDATION_MIN', { min: 10 }, 'Enter a value of at least 10.'],
      ['/probe/required?n=20.01', 'VALIDATION_MAX', { max: 20 }, 'Enter a value of at most 20.'],
      ['/probe/whole?n=2.5', 'VALIDATION_INTEGER', undefined, 'Enter a whole number.'],
      ['/probe/whole?n=0', 'VALIDATION_MIN', { min: 1 }, undefined],
      ['/probe/whole?n=6', 'VALIDATION_MAX', { max: 5 }, undefined],
    ])('%s is a 400 %s', async (path, code, params, message) => {
      const { status, json } = await call(path);

      expect(status).toBe(400);
      expect(json['code']).toBe('VALIDATION_FAILED');
      const errors = json['errors'] as Json[];
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ field: 'n', code });
      expect(errors[0]?.['params']).toEqual(params);
      if (message !== undefined) {
        expect(errors[0]?.['message']).toBe(message);
      }
    });

    it.each([
      ['/probe/text?n=0.5', 0.5],
      ['/probe/text?n=%20-1%20', -1],
    ])('reads the raw text, whatever the parameter is typed as: %s', async (path, n) => {
      const { status, json } = await call(path);

      expect(status).toBe(200);
      expect(json).toEqual({ n });
    });

    it.each(['/probe/text?n=', '/probe/text?n=%20%20', '/probe/text?n=0&n=1'])(
      'refuses blank or repeated raw text as not a number: %s',
      async path => {
        const { status, json } = await call(path);

        expect(status).toBe(400);
        expect((json['errors'] as Json[])[0]).toMatchObject({ code: 'VALIDATION_NUMBER' });
      },
    );
  });

  describe('QueryList', () => {
    it.each([
      ['', null],
      ['?c=', null],
      ['?c=red', ['red']],
      ['?c=red,blue', ['blue', 'red']],
      ['?c=blue&c=red', ['blue', 'red']],
      ['?c=blue,green&c=red', ['blue', 'green', 'red']],
      ['?c=%20red%20,%20blue', ['blue', 'red']],
      ['?c=red&c=red,red', ['red']],
      ['?c=purple', null],
      ['?c=purple,red', ['red']],
      ['?c=RED', null],
      ['?c[$ne]=red', null],
    ])('?c%s gives %j', async (query, c) => {
      const { status, json } = await call(`/probe/list${query}`);

      expect(status).toBe(200);
      expect(json).toEqual({ c });
    });
  });
});

describe('normalizeQueryList', () => {
  const allowed = new Set<Colour>(COLOURS);

  it.each([
    [undefined, undefined],
    [null, undefined],
    [42, undefined],
    [{ $ne: 'red' }, undefined],
    [
      ['red', 7, { x: 1 }, 'blue'],
      ['blue', 'red'],
    ],
    [[], undefined],
  ])('%j gives %j: only strings count', (value, expected) => {
    expect(normalizeQueryList(value, allowed)).toEqual(expected);
  });
});
