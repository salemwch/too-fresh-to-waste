/**
 * The API client's own sign-out: a 401 whose refresh the server refused ends
 * the session here, at once and in the order it always had (cache, Redux,
 * Keychain). The phone's unlink starts only after that, in the background,
 * with no access token (the server has just refused this session's tokens):
 * a hung unlink never keeps the dead session around, and a sign-in that
 * completes while it runs is never touched.
 */

import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

import { registerSessionHandlers } from '@/features/auth/store/registerSessionHandlers';
import { SecureStorage } from '@/services/SecureStorage';
import {
  capturedAccessTokens,
  finishHungUnlink,
  givenUnlink,
  signOutSteps,
} from '@/test-utils/signOutOrder';

import { apiClient } from '../apiClient';

jest.mock(
  '@/services/NotificationService',
  () => jest.requireActual('@/test-utils/signOutOrder').notificationServiceModule,
);
jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { Logger: log, NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() } };
});
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn(async () => 'jwt'),
    // A Keychain write takes a few turns: the unlink must wait for it to land.
    clearAll: jest.fn(async () => {
      for (let i = 0; i < 3; i += 1) await Promise.resolve();
      jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push('clear');
    }),
  },
}));
const mockRefresh = jest.fn();
jest.mock('@/services/authRefresh', () => ({
  refreshTokenSafe: (...a: unknown[]) => mockRefresh(...a),
  getInFlightRefresh: () => null,
}));
jest.mock('@/store/storeAccessor', () => ({
  getAppDispatch: () => (action: { type: string }) => {
    jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push(action.type);
  },
}));
jest.mock('@/features/auth/store/authSlice', () => ({
  forceLocalLogout: () => ({ type: 'forceLocalLogout' }),
}));
jest.mock('@/lib/react-query/queryClient', () => ({ queryClient: { clear: jest.fn() } }));

/** An adapter answering 401, as the server does to an expired access token. */
const unauthorized = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
  const response = { status: 401, statusText: '', data: {}, headers: {}, config };
  throw new AxiosError('401', 'ERR_BAD_REQUEST', config, null, response as AxiosResponse);
};

const request = () => apiClient.get('/orders', { adapter: unauthorized }).catch(() => 'rejected');

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const clearAll = SecureStorage.clearAll as jest.Mock;

describe('apiClient when the server refuses the refresh', () => {
  beforeAll(() => {
    // The real wiring, as the store setup runs it: the sign-out below goes
    // through the handlers it registers, not through an import of the slice.
    registerSessionHandlers();
  });

  beforeEach(() => {
    clearAll.mockClear();
    mockRefresh.mockResolvedValue({
      success: false,
      isTokenRejected: true,
      isNetworkError: false,
      error: 'refresh token rejected',
    });
  });

  it.each(['ok', 'fail'] as const)(
    'ends the session before any unlink work, handing it no token (unlink answers %s)',
    async behaviour => {
      givenUnlink(behaviour);
      await expect(request()).resolves.toBe('rejected');
      await flush();
      expect(signOutSteps).toEqual(['forceLocalLogout', 'clear', 'device-unlink']);
      expect(capturedAccessTokens).toEqual([null]);
    },
  );

  it('never waits for a hung unlink, and a sign-in while it runs keeps its tokens', async () => {
    givenUnlink('hang');
    await expect(request()).resolves.toBe('rejected');
    await flush();
    expect(signOutSteps).toEqual(['forceLocalLogout', 'clear', 'device-unlink']);

    // The user signs in again (new tokens written), then the unlink ends.
    signOutSteps.push('sign-in');
    finishHungUnlink();
    await flush();

    expect(signOutSteps).toEqual([
      'forceLocalLogout',
      'clear',
      'device-unlink',
      'sign-in',
      'device-unlink-done',
    ]);
    expect(clearAll).toHaveBeenCalledTimes(1);
  });

  it('keeps the session and the device link when the refresh only failed to run', async () => {
    mockRefresh.mockResolvedValue({ success: false, isTokenRejected: false, isNetworkError: true });
    givenUnlink('ok');
    await expect(request()).resolves.toBe('rejected');
    await flush();
    expect(signOutSteps).toEqual([]);
    expect(capturedAccessTokens).toEqual([]);
  });
});

/**
 * Cold start: a 401 that lands before the store setup registered the session
 * handlers. Nothing can refresh yet and nothing says the token is dead, so the
 * request fails as it would offline and the session stays: no refresh, no
 * Keychain clear, no logout, no unlink. A fresh module registry stands in for
 * an app whose store has not been created yet.
 */
describe('apiClient before the session handlers are registered', () => {
  it('rejects the 401 and keeps the session and the device link', async () => {
    let coldClient!: typeof apiClient;
    let steps!: string[];
    let tokens!: (string | null)[];
    let coldClearAll!: jest.Mock;
    let log!: { error: jest.Mock };
    /* eslint-disable @typescript-eslint/no-require-imports -- a fresh registry needs require */
    jest.isolateModules(() => {
      ({ apiClient: coldClient } = require('../apiClient') as typeof import('../apiClient'));
      const order =
        require('@/test-utils/signOutOrder') as typeof import('@/test-utils/signOutOrder');
      order.givenUnlink('ok');
      steps = order.signOutSteps;
      tokens = order.capturedAccessTokens;
      coldClearAll = (
        require('@/services/SecureStorage') as typeof import('@/services/SecureStorage')
      ).SecureStorage.clearAll as jest.Mock;
      ({ Logger: log } = require('@/utils/logger') as { Logger: { error: jest.Mock } });
    });
    /* eslint-enable @typescript-eslint/no-require-imports */
    mockRefresh.mockClear();

    const outcome = await coldClient
      .get('/orders', { adapter: unauthorized })
      .catch((e: AxiosError) => e.response?.status);
    await flush();

    expect(outcome).toBe(401);
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(coldClearAll).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
    expect(tokens).toEqual([]);
    expect(log.error).toHaveBeenCalledWith(
      '[API-CLIENT] 401 before the session handlers were registered, session preserved',
      { url: '/orders' },
      expect.any(Error),
    );
  });
});
