/**
 * What `getOfferById` throws is what the offer screens classify: a gone offer
 * (no retry, "See other offers") or a load that may pass ("Retry"). Every
 * screen test mocks this service and throws a hand-built `{ httpStatus }`, so
 * this is the one place the real Axios failure goes through the service.
 */

import { AxiosError, AxiosHeaders } from 'axios';

import { isOfferGone, retryOfferLoad } from '../../utils/offerLoadError';

const mockGet = jest.fn();

jest.mock('@/services/apiClient', () => ({
  apiClient: { get: (...args: unknown[]) => mockGet(...args) },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { offersService } from '../offersService';

const config = { url: '/offers/offer-1', headers: new AxiosHeaders() };

const answered = (status: number): AxiosError =>
  new AxiosError(
    'Request failed',
    'ERR_BAD_REQUEST',
    config,
    {},
    {
      status,
      statusText: '',
      headers: {},
      config,
      data: {},
    },
  );

const noReply = (): AxiosError => new AxiosError('Network Error', 'ERR_NETWORK', config, {});

const loadFailure = async (failure: AxiosError): Promise<unknown> => {
  mockGet.mockRejectedValueOnce(failure);
  try {
    await offersService.getOfferById('offer-1');
  } catch (error) {
    return error;
  }
  throw new Error('getOfferById resolved on a failed request');
};

describe('offersService.getOfferById failures', () => {
  beforeEach(() => mockGet.mockReset());

  it.each([400, 404, 410])('reports %i as a gone offer, never retried', async status => {
    const error = await loadFailure(answered(status));

    expect(isOfferGone(error)).toBe(true);
    expect(retryOfferLoad(0, error)).toBe(false);
  });

  it('reports a server error as a load that may pass', async () => {
    const error = await loadFailure(answered(503));

    expect(isOfferGone(error)).toBe(false);
    expect(retryOfferLoad(0, error)).toBe(true);
  });

  it('reports no reply as a load that may pass', async () => {
    const error = await loadFailure(noReply());

    expect(isOfferGone(error)).toBe(false);
    expect(retryOfferLoad(0, error)).toBe(true);
  });
});
