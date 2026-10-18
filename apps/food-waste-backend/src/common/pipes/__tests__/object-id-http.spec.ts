/**
 * Malformed ids over real HTTP: @ObjectIdParam / @ObjectIdQuery, and the
 * global filter's safety net, through the production filter and pipe.
 *
 * Before: `GET /orders/merchant-revenue-chart` reached `new Types.ObjectId(id)`
 * and answered 500 (the 2026-10-17 k6 run). A malformed id is the caller's
 * mistake: 400 INVALID_ID, in the caller's language.
 *
 * No database and no new dependency: Node's own `fetch` against `listen(0)`.
 */

import { Controller, Get, INestApplication, Param } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Types } from 'mongoose';

import { AR } from '../../errors/catalog/ar';
import { EN } from '../../errors/catalog/en';
import { FR } from '../../errors/catalog/fr';
import { createAppValidationPipe } from '../../errors/validation-pipe';
import { AllExceptionsFilter } from '../../filters/all-exceptions.filter';
import { ObjectIdParam, ObjectIdQuery } from '../object-id.pipe';

const VALID = '6a7cc8351442e84477d1aea1';

@Controller('probe')
class ProbeController {
  @Get('orders/:id')
  order(@ObjectIdParam('id') id: string): { id: string } {
    return { id };
  }

  @Get('list')
  list(@ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string): {
    establishmentId: string | null;
  } {
    return { establishmentId: establishmentId ?? null };
  }

  /** A route that skipped the decorator: the filter's safety net must catch it. */
  @Get('unguarded/:id')
  unguarded(@Param('id') id: string): { id: string } {
    return { id: new Types.ObjectId(id).toHexString() };
  }

  @Get('cast')
  cast(): never {
    throw new mongoose.Error.CastError('ObjectId', 'abc', '_id');
  }

  /** Any other BSON failure is a server fault and must stay 500. */
  @Get('bson-other')
  bsonOther(): never {
    throw new mongoose.mongo.BSON.BSONError('Document is larger than the maximum size');
  }
}

const call = async (base: string, path: string, lang?: string) => {
  const res = await fetch(base + path, { headers: lang ? { 'Accept-Language': lang } : {} });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
};

describe('malformed ids over HTTP', () => {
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

  it('lets a real ObjectId through unchanged', async () => {
    const { status, json } = await call(base, `/probe/orders/${VALID}`);

    expect(status).toBe(200);
    expect(json).toEqual({ id: VALID });
  });

  it.each([
    ['merchant-revenue-chart'],
    ['abcdefghijkl'], // 12 characters: Types.ObjectId.isValid accepts it
    [VALID.slice(1)], // 23 hex
    [`${VALID}0`], // 25 hex
    [`${VALID.slice(0, 23)}g`], // not hex
  ])('answers 400 INVALID_ID for %j, never 500', async id => {
    const { status, json } = await call(base, `/probe/orders/${encodeURIComponent(id)}`);

    expect(status).toBe(400);
    expect(json).toMatchObject({ code: 'INVALID_ID', message: EN.INVALID_ID });
  });

  it.each([
    ['fr', FR.INVALID_ID],
    ['ar', AR.INVALID_ID],
  ])("says so in the caller's language (%s)", async (lang, message) => {
    const { json } = await call(base, '/probe/orders/nope', lang);

    expect(json).toMatchObject({ code: 'INVALID_ID', message });
  });

  it.each([
    ['', null],
    ['?establishmentId=', null],
    [`?establishmentId=${VALID}`, VALID],
  ])('treats an optional query id %j as given or absent', async (query, expected) => {
    const { status, json } = await call(base, `/probe/list${query}`);

    expect(status).toBe(200);
    expect(json).toEqual({ establishmentId: expected });
  });

  it('still refuses a malformed optional query id', async () => {
    const { status, json } = await call(base, '/probe/list?establishmentId=oops');

    expect(status).toBe(400);
    expect(json['code']).toBe('INVALID_ID');
  });

  it('catches a malformed id on a route that skipped the decorator (safety net)', async () => {
    const { status, json } = await call(base, '/probe/unguarded/merchant-revenue-chart');

    expect(status).toBe(400);
    expect(json['code']).toBe('INVALID_ID');
  });

  it('turns a Mongoose ObjectId cast error into 400 INVALID_ID', async () => {
    const { status, json } = await call(base, '/probe/cast');

    expect(status).toBe(400);
    expect(json['code']).toBe('INVALID_ID');
  });

  it('keeps any other BSON error a 500', async () => {
    const { status } = await call(base, '/probe/bson-other');

    expect(status).toBe(500);
  });
});
