/**
 * The table the offline queue decides by, for every shape a replay can fail
 * with: categorizeError's object (what apiClient rejects with when it sets
 * `shouldShowOfflineBanner`: ECONNABORTED, ENOTFOUND, EAI_AGAIN, ECONNREFUSED,
 * ERR_NETWORK, 500, 502, 503, 504), the raw AxiosError (everything else, other
 * 5xx included), a service's Error wrapping either (toServiceError), an error
 * thrown in the app, and values that are not errors at all.
 */

import { AxiosError } from 'axios';

import { toServiceError } from '@/utils/serviceError';
import { categorizeError } from '@/utils/errorCategorization';

import { replayOutcome } from '../offlineReplayOutcome';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const ALREADY_DONE = ['REVIEW_ALREADY_EXISTS'] as const;
const config = { url: '/reviews', headers: {} } as InternalAxiosRequestConfig;

function answered(status: number, code?: string): AxiosError {
  const response: AxiosResponse = {
    data: { status, ...(code !== undefined ? { code } : {}), message: 'Refusé' },
    status,
    statusText: '',
    headers: {},
    config,
  };
  return new AxiosError(`status ${status}`, 'ERR_BAD_REQUEST', config, null, response);
}

/** What apiClient rejects with for this answer: categorized for no reply and 500/502/503/504. */
function asApiClientRejects(error: AxiosError): unknown {
  const categorized = categorizeError(error);
  return categorized.shouldShowOfflineBanner ? categorized : error;
}

describe('replayOutcome', () => {
  describe.each([
    ['as apiClient rejects it', asApiClientRejects],
    [
      'wrapped by a service (toServiceError)',
      (e: AxiosError) => toServiceError(asApiClientRejects(e)),
    ],
  ])('an answer %s', (_shape, wrap) => {
    it.each<[number, string | undefined, string]>([
      [500, undefined, 'retry'],
      [501, undefined, 'retry'],
      [502, undefined, 'retry'],
      [503, undefined, 'retry'],
      [504, undefined, 'retry'],
      [599, undefined, 'retry'],
      [408, undefined, 'retry'],
      [429, 'TOO_MANY_REQUESTS', 'retry'],
      [401, 'SESSION_EXPIRED', 'retry'],
      [409, 'REVIEW_ALREADY_EXISTS', 'delivered'],
      [400, 'REVIEW_ALREADY_EXISTS', 'delivered'],
      [409, 'REVIEW_ALREADY_RESPONDED', 'refused'],
      [409, undefined, 'refused'],
      [400, 'VALIDATION_ERROR', 'refused'],
      [403, 'REVIEW_ORDER_NOT_YOURS', 'refused'],
      [404, 'ORDER_NOT_FOUND', 'refused'],
      [404, undefined, 'refused'],
      [410, undefined, 'refused'],
      [422, undefined, 'refused'],
      [499, undefined, 'refused'],
    ])('%i %s: %s', (status, code, expected) => {
      expect(replayOutcome(wrap(answered(status, code)), ALREADY_DONE)).toBe(expected);
    });
  });

  it('a code that means "already done" for another operation does not count here', () => {
    expect(replayOutcome(answered(409, 'REVIEW_ALREADY_EXISTS'), [])).toBe('refused');
  });

  it.each([
    ['no connection', new AxiosError('Network Error', 'ERR_NETWORK', config)],
    ['a timeout', new AxiosError('timeout', 'ECONNABORTED', config)],
    ['DNS', new AxiosError('getaddrinfo', 'ENOTFOUND', config)],
    ['refused connection', new AxiosError('refused', 'ECONNREFUSED', config)],
  ])('retries %s, as apiClient rejects it and as a service wraps it', (_case, error) => {
    expect(replayOutcome(asApiClientRejects(error), ALREADY_DONE)).toBe('retry');
    expect(replayOutcome(toServiceError(asApiClientRejects(error)), ALREADY_DONE)).toBe('retry');
  });

  it('retries a raw AxiosError with no reply (a timeout axios names ETIMEDOUT)', () => {
    expect(replayOutcome(new AxiosError('timeout', 'ETIMEDOUT', config), ALREADY_DONE)).toBe(
      'retry',
    );
  });

  it.each<[string, unknown]>([
    ['an error thrown in the app', new Error('Favourite changed during the write')],
    ['a reply that was not the envelope', new Error('Invalid response: missing status')],
    ['undefined', undefined],
    ['null', null],
    ['a string', '503'],
    ['a number', 404],
    ['an empty object', {}],
    ['a status that is not a number', { response: { status: '400' } }],
    ['a 2xx in an error', { response: { status: 200 } }],
    ['a 3xx', { response: { status: 304 } }],
  ])('keeps the write for %s: no HTTP refusal, so nothing proves it is lost', (_case, error) => {
    expect(replayOutcome(error, ALREADY_DONE)).toBe('retry');
  });

  it('stops at a cycle in what an error wraps', () => {
    const looping: Record<string, unknown> = { message: 'x' };
    looping['cause'] = looping;

    expect(replayOutcome(looping, ALREADY_DONE)).toBe('retry');
  });
});
