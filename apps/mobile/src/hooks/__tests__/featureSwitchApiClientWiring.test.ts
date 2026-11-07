/**
 * apiClient (placing an order, every signed-in request) reports a kill-switch
 * refusal, so the screen stops offering the feature. Drop its
 * `noteFeatureSwitchRefusal` call and checkout keeps offering delivery after
 * the API said no, for as long as the switch stays off. The auth service's own
 * axios calls are `featureSwitchAuthWiring.test.ts`.
 */
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

import { apiClient } from '@/services/apiClient';

import { subscribeFeatureSwitchRefusal } from '../featureSwitchRefusal';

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

describe('apiClient and the server switches', () => {
  const heard = jest.fn();
  let unsubscribe: () => void = () => undefined;

  beforeEach(() => {
    heard.mockClear();
    unsubscribe = subscribeFeatureSwitchRefusal(heard);
  });
  afterEach(() => unsubscribe());

  it('a 403 DELIVERY_UNAVAILABLE is reported, and the order still fails for its caller', async () => {
    const outcome = await apiClient
      .post('/orders', {}, { adapter: answer(403, 'DELIVERY_UNAVAILABLE') })
      .then(
        () => 'resolved',
        () => 'rejected',
      );

    expect(outcome).toBe('rejected');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('another 403 is not', async () => {
    await apiClient.post('/orders', {}, { adapter: answer(403, 'FORBIDDEN') }).catch(() => 0);
    expect(heard).not.toHaveBeenCalled();
  });
});
