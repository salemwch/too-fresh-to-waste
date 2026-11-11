/**
 * The session routes the signed-in devices section calls, through the real
 * apiClient (its interceptors and `unwrapBackendResponse`); only the network
 * is replaced, by an axios adapter that records each request and answers with
 * the API's envelope. Every consumer test mocks this module, so a wrong path,
 * an unencoded id, a password sent when none was given, or an envelope handed
 * back unwrapped would otherwise pass every suite and fail on a phone.
 */
import {
  AxiosError,
  type AxiosAdapter,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';

import { apiClient } from '@/services/apiClient';

import { sessionsService, type ActiveSession } from '../sessionsService';

jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { Logger: log, NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() } };
});

interface Sent {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly body: unknown;
}

const SESSION: ActiveSession = Object.freeze({
  sessionId: 'laptop-session',
  deviceInfo: { platform: 'Windows', browser: 'Chrome' },
  createdAt: '2026-11-02T08:00:00.000Z',
  lastActivityAt: '2026-11-10T18:05:00.000Z',
  expiresAt: '2026-12-10T18:05:00.000Z',
  isCurrentSession: false,
});

let sent: Sent[] = [];
let reply: (config: InternalAxiosRequestConfig) => AxiosResponse;
let realAdapter: typeof apiClient.defaults.adapter;

/** The API's envelope around `data`, as the server sends it. */
const envelope =
  (data: unknown, status = 200) =>
  (config: InternalAxiosRequestConfig): AxiosResponse => ({
    data: { status, message: 'OK', data },
    status,
    statusText: '',
    headers: {},
    config,
  });

const adapter: AxiosAdapter = async config => {
  const body: unknown = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  sent.push({ method: config.method, url: config.url, body });
  const response = reply(config);
  if (response.status >= 400) {
    throw new AxiosError(String(response.status), 'ERR_BAD_REQUEST', config, null, response);
  }
  return response;
};

beforeAll(() => {
  realAdapter = apiClient.defaults.adapter;
  apiClient.defaults.adapter = adapter;
});
afterAll(() => {
  if (realAdapter === undefined) delete apiClient.defaults.adapter;
  else apiClient.defaults.adapter = realAdapter;
});
beforeEach(() => {
  sent = [];
});

describe('list', () => {
  it('GET /auth/sessions, and hands back the sessions, not the envelope', async () => {
    reply = envelope({ sessions: [SESSION] });

    await expect(sessionsService.list()).resolves.toEqual([SESSION]);
    expect(sent).toEqual([{ method: 'get', url: '/auth/sessions', body: undefined }]);
  });
});

describe('signOut', () => {
  it('POST /auth/terminate-session/<id> with the password', async () => {
    reply = envelope({ success: true });

    await expect(
      sessionsService.signOut('laptop-session', 'Current#Pass1'),
    ).resolves.toBeUndefined();
    expect(sent).toEqual([
      {
        method: 'post',
        url: '/auth/terminate-session/laptop-session',
        body: { currentPassword: 'Current#Pass1' },
      },
    ]);
  });

  it('with no password, sends an empty body: no currentPassword key at all', async () => {
    reply = envelope({ success: true });

    await sessionsService.signOut('laptop-session', undefined);

    expect(sent[0]?.body).toEqual({});
  });

  it('encodes the id, so it stays one path segment', async () => {
    reply = envelope({ success: true });

    await sessionsService.signOut('a/b?c#d', undefined);

    expect(sent[0]?.url).toBe('/auth/terminate-session/a%2Fb%3Fc%23d');
  });

  it('a refusal reaches the caller with its status and code', async () => {
    reply = config => ({
      data: { status: 400, code: 'CURRENT_PASSWORD_INCORRECT', message: 'Wrong' },
      status: 400,
      statusText: '',
      headers: {},
      config,
    });

    const error: unknown = await sessionsService.signOut('laptop-session', 'wrong').catch(e => e);

    expect(error).toBeInstanceOf(AxiosError);
    expect((error as AxiosError<{ code: string }>).response?.status).toBe(400);
    expect((error as AxiosError<{ code: string }>).response?.data.code).toBe(
      'CURRENT_PASSWORD_INCORRECT',
    );
  });
});

describe('signOutOthers', () => {
  it('POST /auth/sessions/end-others with the password, and hands back how many ended', async () => {
    reply = envelope({ endedCount: 2 });

    await expect(sessionsService.signOutOthers('Current#Pass1')).resolves.toBe(2);
    expect(sent).toEqual([
      {
        method: 'post',
        url: '/auth/sessions/end-others',
        body: { currentPassword: 'Current#Pass1' },
      },
    ]);
  });

  it('with no password, an empty body; none ended is 0, not the envelope', async () => {
    reply = envelope({ endedCount: 0 });

    await expect(sessionsService.signOutOthers(undefined)).resolves.toBe(0);
    expect(sent[0]?.body).toEqual({});
  });
});
