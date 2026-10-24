/**
 * One failure, one Sentry event.
 *
 * The query and mutation caches log a failure, then hand it to ErrorHandler,
 * which logs it again. Logger.error sends its Error to Sentry, and Sentry's
 * Dedupe integration drops a repeat only when the two reports carry the same
 * exception. A query that rejected with apiClient's categorized object (no
 * reply, or a 5xx) was reported twice as different things: the plain object by
 * the cache, its AxiosError by ErrorHandler.
 *
 * These run real requests through apiClient and the app's own query client,
 * and read what each Logger.error call would have sent to Sentry.
 */
import { MutationObserver } from '@tanstack/react-query';
import { AxiosError } from 'axios';

import { apiClient } from '@/services/apiClient';
import { Logger } from '@/utils/logger';
import { toServiceError } from '@/utils/serviceError';

import { queryClient } from '../queryClient';

import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('@/utils/toast', () => ({ showErrorToast: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn(), logError: jest.fn() },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn().mockResolvedValue('token'),
    clearAll: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('@/services/authRefresh', () => ({
  getInFlightRefresh: () => null,
  refreshTokenSafe: jest
    .fn()
    .mockResolvedValue({ success: false, isTokenRejected: false, isNetworkError: false }),
}));
jest.mock('@/store/storeAccessor', () => ({ getAppDispatch: () => jest.fn() }));

const reply =
  (status: number): AxiosAdapter =>
  (config: InternalAxiosRequestConfig) => {
    const response: AxiosResponse = { data: {}, status, statusText: '', headers: {}, config };
    return Promise.reject(
      new AxiosError(
        `Request failed with status code ${status}`,
        'ERR_BAD_RESPONSE',
        config,
        null,
        response,
      ),
    );
  };

const noReply: AxiosAdapter = config =>
  Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config));

/** What apiClient rejects with, as a queryFn that calls it directly receives it. */
const rawRequest = (adapter: AxiosAdapter) => () => apiClient.get('/auth/me', { adapter });
/** The same failure through a feature service. */
const viaService = (adapter: AxiosAdapter) => async () => {
  try {
    return await rawRequest(adapter)();
  } catch (error) {
    throw toServiceError(error);
  }
};

/** Every exception Logger.error would have sent to Sentry. */
const reported = (): unknown[] =>
  jest
    .mocked(Logger.error)
    .mock.calls.map(call => call[2])
    .filter(error => error !== undefined);

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  jest.mocked(Logger.error).mockClear();
  queryClient.clear();
});

const FAILURES: Array<[string, () => () => Promise<unknown>]> = [
  ['a 503 rejected by apiClient as is', () => rawRequest(reply(503))],
  ['a 503 through a service', () => viaService(reply(503))],
  ['no reply, rejected by apiClient as is', () => rawRequest(noReply)],
  ['no reply, through a service', () => viaService(noReply)],
];

describe.each(FAILURES)('%s', (_failure, makeFn) => {
  it('a failed query is reported as one exception', async () => {
    await queryClient
      .fetchQuery({ queryKey: ['reporting', _failure], queryFn: makeFn(), retry: false })
      .catch(() => undefined);
    await settle();

    const exceptions = reported();
    expect(exceptions.length).toBeGreaterThan(0);
    expect(new Set(exceptions).size).toBe(1);
    expect(exceptions[0]).toBeInstanceOf(Error);
  });

  it('a failed mutation is reported as one exception', async () => {
    const observer = new MutationObserver(queryClient, { mutationFn: makeFn(), retry: false });
    await observer.mutate().catch(() => undefined);
    await settle();

    const exceptions = reported();
    expect(exceptions.length).toBeGreaterThan(0);
    expect(new Set(exceptions).size).toBe(1);
    expect(exceptions[0]).toBeInstanceOf(Error);
  });
});
