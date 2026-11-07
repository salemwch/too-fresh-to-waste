/**
 * apiClient (every signed-in request: placing an order, confirming a pickup)
 * reports a 426 APP_UPDATE_REQUIRED to the update screen. Drop its
 * `noteUpdateRequired` call and a refused build sees only an error message
 * where it must see the update screen. The auth service's own axios calls are
 * `updateRequiredAuthWiring.test.ts` (a file each: the flag never resets).
 */
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

import { apiClient } from '@/services/apiClient';

import { isUpdateRequiredByServer } from '../updateRequiredSignal';

jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { Logger: log, NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() } };
});

const answer =
  (status: number, code: string) =>
  async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    const response = { status, statusText: '', data: { code }, headers: {}, config };
    throw new AxiosError(
      String(status),
      'ERR_BAD_REQUEST',
      config,
      null,
      response as AxiosResponse,
    );
  };

describe('apiClient and the update screen', () => {
  it('a 400 or 403 does not open it', async () => {
    await apiClient
      .post('/orders', {}, { adapter: answer(400, 'VALIDATION_ERROR') })
      .catch(() => 0);
    await apiClient.post('/orders', {}, { adapter: answer(403, 'FORBIDDEN') }).catch(() => 0);
    expect(isUpdateRequiredByServer()).toBe(false);
  });

  it('a 426 APP_UPDATE_REQUIRED opens it, and the request still fails for its caller', async () => {
    const outcome = await apiClient
      .post('/orders', {}, { adapter: answer(426, 'APP_UPDATE_REQUIRED') })
      .then(
        () => 'resolved',
        () => 'rejected',
      );

    expect(outcome).toBe('rejected');
    expect(isUpdateRequiredByServer()).toBe(true);
  });
});
