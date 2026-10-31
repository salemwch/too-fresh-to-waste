/**
 * The API client's own sign-out: a 401 whose refresh the server refused ends
 * the session here. The phone is unlinked from the account before the
 * session is cleared (the DELETE needs the access token), and the unlink is
 * bounded so a hung network never keeps the dead session around.
 */

import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

import { SIGN_OUT_UNLINK_BUDGET_MS } from '@/features/notifications/services/deviceSignOut';
import { givenUnlink, signOutSteps } from '@/test-utils/signOutOrder';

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
    clearAll: jest.fn(async () => {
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

afterEach(() => {
  jest.useRealTimers();
});

describe('apiClient when the server refuses the refresh', () => {
  beforeEach(() => {
    mockRefresh.mockResolvedValue({
      success: false,
      isTokenRejected: true,
      isNetworkError: false,
      error: 'refresh token rejected',
    });
  });

  it.each(['ok', 'fail'] as const)(
    'unlinks the phone before ending the session (unlink answers %s)',
    async behaviour => {
      givenUnlink(behaviour);
      await expect(request()).resolves.toBe('rejected');
      await Promise.resolve();
      expect(signOutSteps).toEqual(['device-unlink', 'forceLocalLogout', 'clear']);
    },
  );

  it('ends the session once the budget runs out when the unlink hangs', async () => {
    jest.useFakeTimers();
    givenUnlink('hang');
    const pending = request();
    await jest.advanceTimersByTimeAsync(SIGN_OUT_UNLINK_BUDGET_MS - 1);
    expect(signOutSteps).toEqual(['device-unlink']);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe('rejected');
    expect(signOutSteps).toEqual(['device-unlink', 'forceLocalLogout', 'clear']);
  });

  it('keeps the session and the device link when the refresh only failed to run', async () => {
    mockRefresh.mockResolvedValue({ success: false, isTokenRejected: false, isNetworkError: true });
    givenUnlink('ok');
    await expect(request()).resolves.toBe('rejected');
    expect(signOutSteps).toEqual([]);
  });
});
