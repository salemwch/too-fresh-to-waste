import { AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { isRateLimited, isRetryableFailure, responseStatus } from '../http-failure';

const answered = (status: number) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
    data: {},
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });
const noAnswer = new AxiosError('Network Error', 'ERR_NETWORK');

describe('responseStatus', () => {
  it('reads the status of an answer, and nothing when none came', () => {
    expect(responseStatus(answered(404))).toBe(404);
    expect(responseStatus(noAnswer)).toBeUndefined();
    expect(responseStatus(new Error('x'))).toBeUndefined();
    expect(responseStatus(null)).toBeUndefined();
    expect(responseStatus({ response: { status: '500' } })).toBeUndefined();
  });
});

describe('isRateLimited', () => {
  it('is the 429 only', () => {
    expect(isRateLimited(answered(429))).toBe(true);
    expect(isRateLimited(answered(428))).toBe(false);
    expect(isRateLimited(answered(500))).toBe(false);
    expect(isRateLimited(noAnswer)).toBe(false);
  });
});

describe('isRetryableFailure', () => {
  it.each([
    ['no answer', noAnswer],
    ['a plain error', new Error('offline')],
    ['429', answered(429)],
    ['500', answered(500)],
    ['503', answered(503)],
  ])('%s: worth sending again', (_, err) => {
    expect(isRetryableFailure(err)).toBe(true);
  });

  it.each([
    ['400', answered(400)],
    ['404', answered(404)],
    ['410', answered(410)],
    ['499', answered(499)],
  ])("%s: the server's verdict", (_, err) => {
    expect(isRetryableFailure(err)).toBe(false);
  });
});
