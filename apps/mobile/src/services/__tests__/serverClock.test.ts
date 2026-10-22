/**
 * The server clock behind every order deadline the app decides.
 *
 * Two clocks are driven by hand here, separately: the wall clock (`Date.now`,
 * which the customer can change) and the monotonic clock (`performance.now`,
 * which only moves with real time). The module must follow the second and
 * ignore the first once the server has spoken.
 *
 * The last block sends real responses through the real apiClient interceptors
 * (with an axios adapter in place of the network), so a sample that never
 * reaches the clock fails here, not on a customer's phone.
 */

import { recordServerTime, resetServerClock, serverNow, serverNowMs } from '../serverClock';

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    clearAll: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('@/services/authRefresh', () => ({
  getInFlightRefresh: () => null,
  refreshTokenSafe: jest.fn(),
}));
jest.mock('@/store/storeAccessor', () => ({ getAppDispatch: () => jest.fn() }));
jest.mock('@/i18n', () => ({ getCurrentLanguage: () => 'en' }));
jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() },
}));

const SERVER = Date.parse('2026-10-22T09:00:00.000Z');
const HOUR = 60 * 60 * 1000;

let monotonic = 0;
let wall = SERVER;

beforeEach(() => {
  resetServerClock();
  monotonic = 50_000;
  wall = SERVER;
  jest.spyOn(performance, 'now').mockImplementation(() => monotonic);
  jest.spyOn(Date, 'now').mockImplementation(() => wall);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const envelope = (timestamp: unknown) => ({ status: 200, message: 'ok', data: {}, timestamp });

describe('serverNow', () => {
  it('is the phone time before any response has arrived', () => {
    wall = SERVER + 3 * HOUR;

    expect(serverNowMs()).toBe(SERVER + 3 * HOUR);
    expect(serverNow().getTime()).toBe(SERVER + 3 * HOUR);
  });

  it('is the server time once a response carried one, even with the phone an hour ahead', () => {
    wall = SERVER + HOUR;
    recordServerTime(envelope(new Date(SERVER).toISOString()));

    expect(serverNowMs()).toBe(SERVER);
  });

  it('advances with the monotonic clock, not with a phone clock changed afterwards', () => {
    recordServerTime(envelope(new Date(SERVER).toISOString()));

    monotonic += 90_000;
    wall = SERVER - 2 * HOUR; // the customer winds the phone back

    expect(serverNowMs()).toBe(SERVER + 90_000);

    wall = SERVER + 5 * HOUR; // ... and then forward

    expect(serverNowMs()).toBe(SERVER + 90_000);
  });

  it('takes the latest sample', () => {
    recordServerTime(envelope(new Date(SERVER).toISOString()));
    monotonic += 10_000;
    recordServerTime(envelope(new Date(SERVER + 60_000).toISOString()));

    expect(serverNowMs()).toBe(SERVER + 60_000);
  });

  it.each([
    ['an unparseable timestamp', envelope('not a date')],
    ['a numeric timestamp', envelope(12345)],
    ['a missing timestamp', { status: 200, data: {} }],
    ['a null body', null],
    ['a string body', '<html>gateway</html>'],
    ['undefined', undefined],
  ])('ignores %s and keeps the previous sample', (_label, body) => {
    recordServerTime(envelope(new Date(SERVER).toISOString()));
    monotonic += 1000;

    recordServerTime(body);

    expect(serverNowMs()).toBe(SERVER + 1000);
  });

  it('ignores a bad timestamp with no previous sample: still the phone time', () => {
    wall = SERVER + HOUR;
    recordServerTime(envelope('garbage'));

    expect(serverNowMs()).toBe(SERVER + HOUR);
  });

  it('falls back to the wall clock as the monotonic source when performance.now is missing', () => {
    jest.restoreAllMocks();
    jest.spyOn(Date, 'now').mockImplementation(() => wall);
    const original = globalThis.performance;
    Object.defineProperty(globalThis, 'performance', { value: undefined, configurable: true });
    try {
      wall = SERVER + HOUR;
      recordServerTime(envelope(new Date(SERVER).toISOString()));
      wall += 5000;

      expect(serverNowMs()).toBe(SERVER + 5000);
    } finally {
      Object.defineProperty(globalThis, 'performance', { value: original, configurable: true });
    }
  });
});

describe('the apiClient interceptors feed the clock', () => {
  // Required here, after the mocks above are registered.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { apiClient } = require('../apiClient') as typeof import('../apiClient');

  const respond =
    (status: number, data: unknown): AxiosAdapter =>
    (config: InternalAxiosRequestConfig) => {
      const response: AxiosResponse = { data, status, statusText: '', headers: {}, config };
      if (status >= 400) {
        const error = Object.assign(new Error(`Request failed with status code ${status}`), {
          isAxiosError: true,
          config,
          response,
          toJSON: () => ({}),
        });
        return Promise.reject(error);
      }
      return Promise.resolve(response);
    };

  it('records the timestamp of a successful response', async () => {
    wall = SERVER + HOUR;
    const serverTime = new Date(SERVER).toISOString();

    await apiClient.get('/orders/1', { adapter: respond(200, envelope(serverTime)) });

    expect(serverNowMs()).toBe(SERVER);
  });

  it('records the timestamp of an error response too', async () => {
    wall = SERVER - HOUR;
    const body = {
      status: 404,
      message: 'Order not found',
      code: 'ORDER_NOT_FOUND',
      timestamp: new Date(SERVER).toISOString(),
    };

    await expect(apiClient.get('/orders/1', { adapter: respond(404, body) })).rejects.toBeTruthy();

    expect(serverNowMs()).toBe(SERVER);
  });

  it('a response without a timestamp leaves the clock as it was', async () => {
    recordServerTime(envelope(new Date(SERVER).toISOString()));
    monotonic += 2000;

    await apiClient.get('/health', { adapter: respond(200, { ok: true }) });

    expect(serverNowMs()).toBe(SERVER + 2000);
  });
});
