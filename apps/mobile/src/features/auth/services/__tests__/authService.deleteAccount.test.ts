/**
 * Closing the account: `DELETE /auth/me` with the access token and the
 * re-authentication body, through the real authService and axios; only the
 * network is replaced, by an axios adapter that records the request. The
 * Privacy screen's suite mocks this module, so a wrong method, a password sent
 * when none was given, or a refusal that loses its code would otherwise pass
 * every suite. Nothing the service logs holds the password.
 */
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';

import { authService } from '@/features/auth/services/authService';
import { Logger, NetworkLogger } from '@/utils/logger';

jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { Logger: log, NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() } };
});

const PASSWORD = 'Current#Pass1';

let sent: InternalAxiosRequestConfig[] = [];
let status = 200;
let body: unknown = { status: 200, message: 'OK', data: { success: true } };
let realAdapter: typeof axios.defaults.adapter;

const adapter: AxiosAdapter = async config => {
  sent.push(config);
  const response = { data: body, status, statusText: '', headers: {}, config };
  if (status >= 400) {
    throw new AxiosError(String(status), 'ERR_BAD_REQUEST', config, null, response);
  }
  return response;
};

const sentBody = (): unknown => {
  const data: unknown = sent[0]?.data;
  return typeof data === 'string' ? JSON.parse(data) : data;
};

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
  status = 200;
  body = { status: 200, message: 'OK', data: { success: true } };
  jest.clearAllMocks();
});

it('DELETE /auth/me with the bearer token and the password, and logs no password', async () => {
  await expect(authService.deleteAccount('jwt', PASSWORD)).resolves.toBeUndefined();

  expect(sent).toHaveLength(1);
  expect(sent[0]?.method).toBe('delete');
  expect(sent[0]?.url).toMatch(/\/auth\/me$/u);
  expect(sent[0]?.headers['Authorization']).toBe('Bearer jwt');
  expect(sentBody()).toEqual({ currentPassword: PASSWORD });

  const logged = JSON.stringify([
    jest.mocked(Logger.info).mock.calls,
    jest.mocked(Logger.debug).mock.calls,
    jest.mocked(NetworkLogger.logRequest).mock.calls,
    jest.mocked(NetworkLogger.logResponse).mock.calls,
  ]);
  expect(logged).not.toContain(PASSWORD);
});

it('with no password, an empty body', async () => {
  await authService.deleteAccount('jwt', undefined);

  expect(sentBody()).toEqual({});
});

it('a refusal reaches the caller with its code and status, and nothing logged holds the password', async () => {
  status = 400;
  body = {
    status: 400,
    code: 'CURRENT_PASSWORD_INCORRECT',
    message: 'That password is not correct.',
  };

  const error: unknown = await authService.deleteAccount('jwt', PASSWORD).catch(e => e);

  expect(error).toMatchObject({
    errorCode: 'CURRENT_PASSWORD_INCORRECT',
    code: 400,
    message: 'That password is not correct.',
  });
  expect(JSON.stringify(error)).not.toContain(PASSWORD);
  const logged = JSON.stringify([
    jest.mocked(Logger.debug).mock.calls,
    jest.mocked(Logger.warn).mock.calls,
    jest.mocked(Logger.error).mock.calls,
  ]);
  expect(logged).not.toContain(PASSWORD);
});
