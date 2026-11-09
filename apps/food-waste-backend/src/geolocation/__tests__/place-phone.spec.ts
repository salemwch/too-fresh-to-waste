/**
 * `GET /geolocation/place-phone`, over HTTP, with the real controller,
 * GooglePlacesService and PhoneNumberService. Only Google's HTTP call is
 * replaced (the axios instance GooglePlacesService builds).
 *
 * - The request: Place Details (New) on that place id, field mask
 *   `nationalPhoneNumber,internationalPhoneNumber`, no session token, never
 *   cached (two asks, two calls).
 * - The answer: `{ phoneNumber }` in E.164, or null when the listing shows no
 *   number, shows one that does not parse, or Google fails.
 * - A place id that is not one never reaches Google; 20 asks an hour per IP.
 */

import type { AddressInfo } from 'net';

import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import axios, { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { GeolocationController } from '../controllers/geolocation.controller';
import { GeoCacheService } from '../services/geo-cache.service';
import { GeolocationService } from '../services/geolocation.service';
import { GooglePlacesService } from '../services/google-places.service';
import { ProximitySearchService } from '../services/proximity-search.service';

const PLACE_ID = 'ChIJZa7pLMDy4RIRkHFwgn4ruUc';

type Json = Record<string, unknown>;

describe('GET /geolocation/place-phone', () => {
  let app: INestApplication;
  let baseUrl: string;
  const googleGet = jest.fn();

  const ask = async (query: string): Promise<{ status: number; body: Json }> => {
    const path = `/geolocation/place-phone${query}`;
    const res = await fetch(`${baseUrl}${path}`);
    await assertFetchContract('GET', '/geolocation/place-phone', res);
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
  };

  const phoneOf = (body: Json): unknown => (body['data'] as Json | undefined)?.['phoneNumber'];

  const googleAnswers = (data: unknown): void => {
    googleGet.mockResolvedValue({ data });
  };

  beforeEach(async () => {
    googleGet.mockReset();
    jest.spyOn(axios, 'create').mockReturnValue({
      get: googleGet,
      post: jest.fn(),
    } as unknown as AxiosInstance);

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ GOOGLE_PLACES_API_KEY: 'test-places-key' })],
        }),
        // In memory, fresh for each test: the route's own 20 / hour applies.
        ThrottlerModule.forRoot({ throttlers: [{ name: 'default', ttl: 60_000, limit: 1000 }] }),
      ],
      controllers: [GeolocationController],
      providers: [
        GooglePlacesService,
        PhoneNumberService,
        { provide: GeolocationService, useValue: {} },
        { provide: ProximitySearchService, useValue: {} },
        { provide: GeoCacheService, useValue: {} },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(createAppValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  it('asks Place Details for the phone fields only, with no session token', async () => {
    googleAnswers({ internationalPhoneNumber: '+216 71 123 456' });

    await ask(`?placeId=${PLACE_ID}`);

    expect(googleGet).toHaveBeenCalledTimes(1);
    expect(googleGet).toHaveBeenCalledWith(`/places/${PLACE_ID}`, {
      headers: { 'X-Goog-FieldMask': 'nationalPhoneNumber,internationalPhoneNumber' },
    });
    const options = googleGet.mock.calls[0]?.[1] as Json;
    expect(options).not.toHaveProperty('params');
  });

  it('answers the international number in E.164', async () => {
    googleAnswers({
      internationalPhoneNumber: '+216 71 123 456',
      nationalPhoneNumber: '71 999 999',
    });

    const reply = await ask(`?placeId=${PLACE_ID}`);

    expect(reply.status).toBe(200);
    expect(phoneOf(reply.body)).toBe('+21671123456');
  });

  it('falls back to the national number when the international one does not parse', async () => {
    googleAnswers({ internationalPhoneNumber: '12', nationalPhoneNumber: '71 123 456' });

    const reply = await ask(`?placeId=${PLACE_ID}`);

    expect(reply.status).toBe(200);
    expect(phoneOf(reply.body)).toBe('+21671123456');
  });

  it('reads a national number as Tunisian when that is all the listing has', async () => {
    googleAnswers({ nationalPhoneNumber: '71 123 456' });

    const reply = await ask(`?placeId=${PLACE_ID}`);

    expect(phoneOf(reply.body)).toBe('+21671123456');
  });

  it.each([
    ['no phone on the listing', {}],
    ['an empty answer', undefined],
    ['a number that does not parse', { internationalPhoneNumber: '12' }],
    ['neither number parses', { internationalPhoneNumber: '12', nationalPhoneNumber: '34' }],
  ])('%s: { phoneNumber: null }', async (_label, data) => {
    googleAnswers(data);

    const reply = await ask(`?placeId=${PLACE_ID}`);

    expect(reply.status).toBe(200);
    expect(reply.body['data']).toEqual({ phoneNumber: null });
  });

  it.each([403, 404, 500])('Google answers %s: { phoneNumber: null }, not an error', async code => {
    googleGet.mockRejectedValue(
      new AxiosError('Request failed', String(code), undefined, undefined, {
        status: code,
        statusText: 'error',
        data: {},
        headers: {},
        config: { headers: new AxiosHeaders() },
      }),
    );

    const reply = await ask(`?placeId=${PLACE_ID}`);

    expect(reply.status).toBe(200);
    expect(reply.body['data']).toEqual({ phoneNumber: null });
  });

  it('never caches: the same place asked twice is two Google calls', async () => {
    googleAnswers({ internationalPhoneNumber: '+216 71 123 456' });

    await ask(`?placeId=${PLACE_ID}`);
    await ask(`?placeId=${PLACE_ID}`);

    expect(googleGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['missing', ''],
    ['empty', '?placeId='],
    ['a path', '?placeId=..%2Fplaces%2Fother'],
    ['a query', '?placeId=abc%3FsessionToken%3Dx'],
    ['too long', `?placeId=${'a'.repeat(301)}`],
  ])('a place id %s: 400 and Google is not called', async (_label, query) => {
    const reply = await ask(query);

    expect(reply.status).toBe(400);
    expect(googleGet).not.toHaveBeenCalled();
  });

  it('allows 20 asks an hour from one address, then 429', async () => {
    googleAnswers({});

    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      statuses.push((await ask(`?placeId=${PLACE_ID}`)).status);
    }

    expect(statuses.slice(0, 20).every(s => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    expect(googleGet).toHaveBeenCalledTimes(20);
  });
});
