/**
 * The review refusal codes and the copy that renders them are two halves of
 * one chain (.claude/rules/registration-chains.md). i18next does not
 * type-check keys, so a code without its translation would ship as a raw key
 * path, in the locale nobody tested. This checks that chain, the mapping
 * itself (a known code gets its own message, anything else the generic one,
 * never the server's text). The codes come from `@foodwaste/shared`; that
 * each is a backend catalog code, and that the list is what the create path
 * throws, is checked by the backend (shared-error-codes.spec.ts,
 * review-create-error-codes.spec.ts).
 */

import { REVIEW_CREATE_ERROR_CODES } from '@foodwaste/shared';
import { AxiosError } from 'axios';

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { categorizeError } from '@/utils/errorCategorization';
import { toServiceError } from '@/utils/serviceError';

import {
  isReviewAlreadyDone,
  REVIEW_ALREADY_REVIEWED_KEY,
  REVIEW_ERROR_KEYS,
  REVIEW_GENERIC_ERROR_KEY,
  REVIEW_REFUSAL_KEYS,
  reviewErrorKey,
} from '../reviewErrors';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const LOCALES = { en, fr, ar } as const;

const lookup = (tree: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

const config = { url: '/reviews', headers: {} } as InternalAxiosRequestConfig;

/** An answer from the API, as apiClient rejects with it. */
function answered(status: number, code?: string): unknown {
  const response: AxiosResponse = {
    data: { status, ...(code !== undefined ? { code } : {}), message: 'Refusé' },
    status,
    statusText: '',
    headers: {},
    config,
  };
  const error = new AxiosError(`status ${status}`, 'ERR_BAD_REQUEST', config, null, response);
  const categorized = categorizeError(error);
  return categorized.shouldShowOfflineBanner ? categorized : error;
}

const ALL_KEYS = [
  REVIEW_ALREADY_REVIEWED_KEY,
  REVIEW_GENERIC_ERROR_KEY,
  ...REVIEW_ERROR_KEYS.values(),
];

describe('every review error key is translated', () => {
  describe.each(Object.entries(LOCALES))('%s', (_locale, tree) => {
    it.each(ALL_KEYS)('%s', key => {
      const text = lookup(tree, key);
      expect(typeof text).toBe('string');
      expect((text as string).trim()).not.toBe('');
    });
  });
});

describe('reviewErrorKey', () => {
  describe.each([
    ['as apiClient rejects it', (e: unknown) => e],
    ['wrapped by a service (toServiceError)', (e: unknown) => toServiceError(e)],
  ])('an answer %s', (_shape, wrap) => {
    it.each([...REVIEW_ERROR_KEYS.entries()])('%s -> %s', (code, key) => {
      expect(reviewErrorKey(wrap(answered(400, code)))).toBe(key);
    });

    it.each<[number, string | undefined]>([
      [400, 'VALIDATION_ERROR'],
      [409, 'REVIEW_ALREADY_REPORTED'],
      [400, 'constructor'],
      [500, undefined],
      [501, undefined],
      [404, undefined],
    ])('%i %s: the generic copy', (status, code) => {
      expect(reviewErrorKey(wrap(answered(status, code)))).toBe(REVIEW_GENERIC_ERROR_KEY);
    });

    it('a 429 with no code (a proxy) is "too many attempts"', () => {
      expect(reviewErrorKey(wrap(answered(429)))).toBe('reviews.errors.tooManyAttempts');
    });
  });

  it.each([undefined, null, 'boom', new Error('thrown in the app')])(
    '%p: the generic copy',
    error => {
      expect(reviewErrorKey(error)).toBe(REVIEW_GENERIC_ERROR_KEY);
    },
  );
});

describe('isReviewAlreadyDone', () => {
  it.each<[number, string | undefined, boolean]>([
    [409, 'REVIEW_ALREADY_EXISTS', true],
    // The code decides, as in the offline replay (offlineReplayOutcome).
    [400, 'REVIEW_ALREADY_EXISTS', true],
    [409, 'REVIEW_ALREADY_REPORTED', false],
    [409, undefined, false],
    [400, 'REVIEW_ORDER_NOT_COMPLETED', false],
    [500, undefined, false],
  ])('%i %s: %p', (status, code, expected) => {
    expect(isReviewAlreadyDone(answered(status, code))).toBe(expected);
    expect(isReviewAlreadyDone(toServiceError(answered(status, code)))).toBe(expected);
  });

  it('no reply at all is not "already reviewed"', () => {
    expect(isReviewAlreadyDone(new AxiosError('Network Error', 'ERR_NETWORK', config))).toBe(false);
  });
});

describe('every code the create route answers with has its answer', () => {
  /**
   * The codes the generic "could not submit, try again" is the right answer
   * for (the reasons are on each entry in reviewErrors.ts). Pinned, so a code
   * does not fall to the generic copy by a slip in the table.
   */
  const DELIBERATELY_GENERIC = ['AUTH_REQUIRED', 'REVIEWS_LOAD_FAILED', 'REVIEW_FAILED'];

  it.each([...REVIEW_CREATE_ERROR_CODES])('%s', code => {
    const answer = isReviewAlreadyDone(answered(400, code))
      ? 'already reviewed'
      : reviewErrorKey(answered(400, code)) === REVIEW_GENERIC_ERROR_KEY
        ? 'generic'
        : 'own copy';
    const expected =
      code === 'REVIEW_ALREADY_EXISTS'
        ? 'already reviewed'
        : DELIBERATELY_GENERIC.includes(code)
          ? 'generic'
          : 'own copy';
    expect({ code, answer }).toEqual({ code, answer: expected });
  });

  it('answers no code outside the shared list (the table is the list)', () => {
    expect(Object.keys(REVIEW_REFUSAL_KEYS).sort()).toEqual([...REVIEW_CREATE_ERROR_CODES].sort());
    expect(
      DELIBERATELY_GENERIC.every(code =>
        (REVIEW_CREATE_ERROR_CODES as readonly string[]).includes(code),
      ),
    ).toBe(true);
  });
});
