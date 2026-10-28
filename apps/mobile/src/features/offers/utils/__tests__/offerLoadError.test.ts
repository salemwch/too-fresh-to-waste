import { toServiceError } from '@/utils/serviceError';

import { isOfferGone, retryOfferLoad } from '../offerLoadError';

import type { AxiosError } from 'axios';

const withStatus = (httpStatus: number) => Object.assign(new Error('x'), { httpStatus });
const noReply = Object.assign(new Error('x'), { isNetworkFailure: true as const });

describe('isOfferGone', () => {
  // 400 is INVALID_ID, a malformed id: on this route nothing else answers it.
  it.each([400, 404, 410])('is gone when the server answers %i', status => {
    expect(isOfferGone(withStatus(status))).toBe(true);
  });

  it.each([401, 403, 429, 500, 502, 503])('is not gone on %i', status => {
    expect(isOfferGone(withStatus(status))).toBe(false);
  });

  it('is not gone when the server never answered', () => {
    expect(isOfferGone(noReply)).toBe(false);
  });

  it.each([null, undefined, 'boom', {}, { httpStatus: '404' }])(
    'is not gone for %p, which says nothing about the offer',
    error => {
      expect(isOfferGone(error)).toBe(false);
    },
  );
});

describe('retryOfferLoad', () => {
  it('never retries a gone offer', () => {
    expect(retryOfferLoad(0, withStatus(404))).toBe(false);
  });

  it('retries a load with no reply twice, then lets the error show', () => {
    expect(retryOfferLoad(0, noReply)).toBe(true);
    expect(retryOfferLoad(1, noReply)).toBe(true);
    expect(retryOfferLoad(2, noReply)).toBe(false);
  });

  it('retries a server error', () => {
    expect(retryOfferLoad(0, withStatus(503))).toBe(true);
  });
});

/**
 * The seam with the service: offersService throws what toServiceError builds
 * from the Axios error, and that is what reaches the screen.
 */
describe('an offer load as offersService reports it', () => {
  const axiosFailure = (status?: number): AxiosError =>
    Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      config: { url: '/offers/offer-1' },
      ...(status !== undefined ? { response: { status, data: {} } } : {}),
    }) as unknown as AxiosError;

  it('is gone, and not retried, when the API answers 404', () => {
    const error = toServiceError(axiosFailure(404));
    expect(isOfferGone(error)).toBe(true);
    expect(retryOfferLoad(0, error)).toBe(false);
  });

  it('is retried, not gone, when no answer came back', () => {
    const error = toServiceError(axiosFailure());
    expect(isOfferGone(error)).toBe(false);
    expect(retryOfferLoad(0, error)).toBe(true);
  });
});
