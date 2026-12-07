/**
 * `verifyEmailWithoutSignIn` (R-MOB-1): a verification link this device did
 * not ask for verifies its address, and the session the backend opens with
 * every verification is ended at once. Through the real authService and
 * axios; only the network is replaced, by an adapter that records requests.
 */
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';

import { authService } from '@/features/auth/services/authService';
import { Logger } from '@/utils/logger';

jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { Logger: log, NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() } };
});

let sent: InternalAxiosRequestConfig[] = [];
/** The answer per path ending: status and envelope data. */
let answers: Record<string, { status: number; data: unknown }> = {};
let realAdapter: typeof axios.defaults.adapter;

const adapter: AxiosAdapter = async config => {
  sent.push(config);
  const path = Object.keys(answers).find(end => (config.url ?? '').endsWith(end));
  const answer = path ? answers[path]! : { status: 200, data: {} };
  const response = {
    data: { status: answer.status, message: 'x', data: answer.data },
    status: answer.status,
    statusText: '',
    headers: {},
    config,
  };
  if (answer.status >= 400) {
    throw new AxiosError(String(answer.status), 'ERR_BAD_REQUEST', config, null, response);
  }
  return response;
};

const calls = () =>
  sent.map(c => ({
    url: (c.url ?? '').replace(/^.*\/auth/, '/auth'),
    body: typeof c.data === 'string' ? (JSON.parse(c.data) as unknown) : c.data,
    authorization: (c.headers as Record<string, unknown> | undefined)?.['Authorization'],
  }));

beforeAll(() => {
  realAdapter = axios.defaults.adapter;
  axios.defaults.adapter = adapter;
});
afterAll(() => {
  if (realAdapter === undefined) delete axios.defaults.adapter;
  else axios.defaults.adapter = realAdapter;
});
beforeEach(() => {
  sent = [];
  answers = {};
  jest.clearAllMocks();
});

const verified = {
  user: { userId: 'u-9', email: 'sender@example.tn' },
  tokens: { accessToken: 'sender-access', refreshToken: 'sender-refresh', expiresIn: 900 },
};

describe('authService.verifyEmailWithoutSignIn', () => {
  it('verifies by the token alone, then ends the session it opened', async () => {
    answers = { '/verify-email': { status: 200, data: verified } };

    await authService.verifyEmailWithoutSignIn('tok-1');

    expect(calls()).toEqual([
      { url: '/auth/verify-email', body: { token: 'tok-1' }, authorization: undefined },
      { url: '/auth/logout', body: undefined, authorization: 'Bearer sender-access' },
    ]);
  });

  it('a session that cannot be ended still leaves the address verified: no throw, a warning', async () => {
    answers = {
      '/verify-email': { status: 200, data: verified },
      '/logout': { status: 500, data: null },
    };

    await expect(authService.verifyEmailWithoutSignIn('tok-1')).resolves.toBeUndefined();
    expect(jest.mocked(Logger.warn).mock.calls.map(call => call[0])).toContain(
      'Could not end the session a verification opened',
    );
  });

  it('an answer with no session (an inactive account) ends nothing', async () => {
    answers = { '/verify-email': { status: 200, data: { user: verified.user } } };

    await authService.verifyEmailWithoutSignIn('tok-1');

    expect(calls().map(c => c.url)).toEqual(['/auth/verify-email']);
  });

  it('a refused token throws, so the screen says the link is invalid', async () => {
    answers = { '/verify-email': { status: 400, data: null } };

    await expect(authService.verifyEmailWithoutSignIn('bad')).rejects.toBeTruthy();
    expect(calls().map(c => c.url)).toEqual(['/auth/verify-email']);
  });
});
