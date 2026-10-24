/**
 * The review refusal codes and the copy that renders them are two halves of
 * one chain (.claude/rules/registration-chains.md). i18next does not
 * type-check keys, so a code without its translation would ship as a raw key
 * path, in the locale nobody tested. This checks that chain, the mapping
 * itself (a known code gets its own message, anything else the generic one,
 * never the server's text), and that every mapped code is one the backend
 * declares, so a code renamed there fails here instead of quietly turning
 * into "could not submit".
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { AxiosError } from 'axios';

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { categorizeError } from '@/utils/errorCategorization';
import { toServiceError } from '@/utils/serviceError';

import {
  isReviewAlreadyDone,
  REVIEW_ALREADY_DONE_CODES,
  REVIEW_ALREADY_REVIEWED_KEY,
  REVIEW_ERROR_KEYS,
  REVIEW_GENERIC_ERROR_KEY,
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

describe('the review codes the app maps exist in the backend catalog', () => {
  const catalog = readFileSync(
    join(__dirname, '../../../../../../food-waste-backend/src/common/errors/catalog/en.ts'),
    'utf8',
  );
  const declared = (code: string) => new RegExp(`^\\s+${code}:`, 'm').test(catalog);

  it.each([...REVIEW_ALREADY_DONE_CODES, ...REVIEW_ERROR_KEYS.keys()])('%s', code => {
    expect(declared(code)).toBe(true);
  });

  it('the check can fail (a made-up code is not found)', () => {
    expect(declared('NOT_A_REAL_CODE_XYZ')).toBe(false);
  });
});

/**
 * The claim in reviewErrors.ts, made checkable: every code `POST /reviews`
 * refuses with has its own copy, unless it is listed below as deliberately
 * generic.
 *
 * A source read, not an import, because nothing else lists them: the codes
 * cross the HTTP boundary as plain strings, and neither the generated OpenAPI
 * types nor the catalog say which endpoint throws which code. So this reads
 * the controller's and the service's `create`, and every `this.<method>(` of
 * the same file they call, and collects the `appError('...')` and
 * `code: '...'` codes in them. The imported helpers create calls
 * (review-highlights, recomputeEstablishmentReviewStats) throw no coded error
 * today; a new coded throw there would not be seen by this scan.
 */
describe('every code the review create path throws has its copy', () => {
  // Whole paths, so scripts/ci/plan.sh's cross-read table (checked by
  // scripts/__tests__/plan.test.mjs) sees what this suite reads.
  const CONTROLLER = join(
    __dirname,
    '../../../../../../food-waste-backend/src/reviews/reviews.controller.ts',
  );
  const SERVICE = join(
    __dirname,
    '../../../../../../food-waste-backend/src/reviews/reviews.service.ts',
  );

  /**
   * Codes the generic "could not submit, try again" is the right answer for,
   * and why. A code here must still be thrown (checked below), so the list
   * cannot outlive the reason.
   */
  const DELIBERATELY_GENERIC: ReadonlyMap<string, string> = new Map([
    ['REVIEW_FAILED', 'a 500: nothing the user did, so trying again is the advice'],
    [
      'REVIEWS_LOAD_FAILED',
      'a 500 after the save; a retry answers REVIEW_ALREADY_EXISTS and the sheet closes',
    ],
    ['AUTH_REQUIRED', 'unreachable: the JWT guard refuses a request with no user first'],
  ]);

  /** The body of a class method, from its signature to the closing brace at class indent. */
  function methodBody(source: string, name: string): string | undefined {
    const start = new RegExp(
      String.raw`^ {2}(?:(?:private|public|protected)\s+)?(?:async\s+)?${name}\(`,
      'm',
    ).exec(source);
    if (start === null) return undefined;
    const rest = source.slice(start.index);
    const end = /\r?\n {2}\}\r?\n/.exec(rest);
    return end === null ? rest : rest.slice(0, end.index + end[0].length);
  }

  /** Codes thrown by `entry` and, transitively, by the same-file methods it calls. */
  function thrownCodes(file: string, entry: string): Set<string> {
    const source = readFileSync(file, 'utf8');
    const codes = new Set<string>();
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const name = queue.pop() as string;
      if (seen.has(name)) continue;
      seen.add(name);
      const body = methodBody(source, name);
      if (body === undefined) continue;
      for (const m of body.matchAll(/appError\(\s*['"]([A-Z0-9_]+)['"]/g))
        codes.add(m[1] as string);
      for (const m of body.matchAll(/\bcode:\s*['"]([A-Z0-9_]+)['"]/g)) codes.add(m[1] as string);
      for (const m of body.matchAll(/\bthis\.(\w+)\(/g)) queue.push(m[1] as string);
    }
    return codes;
  }

  const thrown = [
    ...new Set([...thrownCodes(CONTROLLER, 'create'), ...thrownCodes(SERVICE, 'create')]),
  ].sort();

  it('the scan reads the create path (a code thrown first in it is found)', () => {
    // If the method could not be found the set would be empty and every case
    // below would pass for nothing.
    expect(thrown).toEqual(
      expect.arrayContaining(['REVIEW_ORDER_REQUIRED', 'REVIEW_ALREADY_EXISTS']),
    );
  });

  it.each(thrown)('%s has its own copy, or is deliberately generic', code => {
    const handledAs = REVIEW_ERROR_KEYS.has(code)
      ? 'own copy'
      : REVIEW_ALREADY_DONE_CODES.includes(code)
        ? 'already reviewed'
        : DELIBERATELY_GENERIC.has(code)
          ? 'generic'
          : 'UNMAPPED';
    expect({ code, handledAs }).not.toEqual({ code, handledAs: 'UNMAPPED' });
  });

  it.each([...DELIBERATELY_GENERIC.keys()])(
    '%s (deliberately generic) is still thrown there',
    code => {
      expect(thrown).toContain(code);
      expect(REVIEW_ERROR_KEYS.has(code)).toBe(false);
    },
  );
});
