/**
 * The cancel / report error codes and the copy that renders them are two
 * halves of one chain (.claude/rules/registration-chains.md). i18next does not
 * type-check keys, so a code without its translation would ship as a raw key
 * path, in the locale nobody tested. This is the check for that chain, plus
 * the mapping itself: a known code gets its own message, a request that never
 * got an answer (timeout, no connection) gets the network one, anything else
 * (a 5xx, an unknown code) the translated generic one, never the server's text.
 *
 * The code lists come from `@foodwaste/shared`; that every one of them is a
 * backend catalog code is checked by the backend's error-code-parity.spec.ts.
 */

import { ORDER_CANCEL_ERROR_CODES, ORDER_ISSUE_ERROR_CODES } from '@foodwaste/shared';

import { readFileSync } from 'fs';
import { join } from 'path';

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import {
  CANCEL_ERROR_GENERIC_KEY,
  CANCEL_ERROR_KEYS,
  CANCEL_ERROR_NETWORK_KEY,
  CANCEL_ERROR_NOT_CANCELLABLE_KEY,
  CANCEL_NOT_CANCELLABLE_CODES,
  ORDER_ISSUE_API_ERRORS,
  ORDER_ISSUE_ERROR_KEYS,
  ORDER_ISSUE_GENERIC_ERROR_KEY,
  ORDER_ISSUE_NETWORK_ERROR_KEY,
  cancelErrorCode,
  cancelErrorKey,
  isCancelRefusal,
  isNetworkFailure,
  orderIssueErrorCode,
  orderIssueErrorKey,
} from '../orderIssueErrors';

const LOCALES = { en, fr, ar } as const;

const lookup = (tree: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

/** ordersService rethrows an Error carrying the backend code. */
const serviceError = (code: string) => Object.assign(new Error('translated by the API'), { code });

/** An axios error that did not go through ordersService. */
const axiosError = (code: string) => ({
  isAxiosError: true,
  response: { status: 400, data: { status: 400, code, message: 'server text' } },
});

describe.each(Object.entries(LOCALES))('%s', (_locale, messages) => {
  const every = [
    ...ORDER_ISSUE_ERROR_CODES.map(code => orderIssueErrorKey(serviceError(code))),
    ...ORDER_ISSUE_API_ERRORS.map(entry => entry.key),
    ORDER_ISSUE_NETWORK_ERROR_KEY,
    ORDER_ISSUE_GENERIC_ERROR_KEY,
    ...ORDER_CANCEL_ERROR_CODES.map(code => CANCEL_ERROR_KEYS[code]),
    CANCEL_ERROR_NOT_CANCELLABLE_KEY,
    CANCEL_ERROR_NETWORK_KEY,
    CANCEL_ERROR_GENERIC_KEY,
  ];

  it.each(every)('translates %s', key => {
    const message = lookup(messages, key);
    expect(typeof message).toBe('string');
    expect((message as string).trim()).not.toBe('');
  });

  it('has no orderIssue.errors entry that no code can produce', () => {
    expect(Object.keys(lookup(messages, 'orderIssue.errors') as object).sort()).toEqual(
      [
        ...ORDER_ISSUE_ERROR_CODES,
        ...ORDER_ISSUE_API_ERRORS.map(entry => entry.key.replace('orderIssue.errors.', '')),
        'network',
        'generic',
      ].sort(),
    );
  });

  it('translates every reason label and hint', () => {
    for (const reason of [
      'shop_closed',
      'not_as_described',
      'wrong_or_missing_items',
      'food_safety',
      'other',
    ]) {
      expect(typeof lookup(messages, `orderIssue.reasons.${reason}.label`)).toBe('string');
      expect(typeof lookup(messages, `orderIssue.reasons.${reason}.hint`)).toBe('string');
    }
  });
});

describe('orderIssueErrorKey', () => {
  it.each([...ORDER_ISSUE_ERROR_CODES])('maps %s from a service error to its own message', code => {
    expect(orderIssueErrorKey(serviceError(code))).toBe(`orderIssue.errors.${code}`);
    expect(ORDER_ISSUE_ERROR_KEYS[code]).toBe(`orderIssue.errors.${code}`);
    expect(orderIssueErrorCode(serviceError(code))).toBe(code);
  });

  it.each([...ORDER_ISSUE_ERROR_CODES])('maps %s from a raw axios error too', code => {
    expect(orderIssueErrorKey(axiosError(code))).toBe(`orderIssue.errors.${code}`);
  });

  it.each([
    ['an unknown code', serviceError('SOMETHING_NEW')],
    ['a cancel code', serviceError('CANCEL_WINDOW_CLOSED')],
    ['a cancelled request', Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' })],
    ['a 5xx with no code', Object.assign(new Error('Internal'), { isNetworkFailure: false })],
    ['an error with no code', new Error('boom')],
    ['a non-error', 'boom'],
    ['null', null],
  ])('falls back to the generic message for %s', (_label, error) => {
    expect(orderIssueErrorKey(error)).toBe('orderIssue.errors.generic');
    expect(orderIssueErrorCode(error)).toBeNull();
  });
});

describe('a request that never got an answer', () => {
  it.each([
    [
      'ordersService marked it (no response)',
      Object.assign(new Error('x'), { isNetworkFailure: true }),
    ],
    [
      'an axios timeout (XHR adapter)',
      Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }),
    ],
    ['an axios timeout (clarified)', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })],
    ['no connection', Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })],
  ])('%s: the retryable network message', (_label, error) => {
    expect(isNetworkFailure(error)).toBe(true);
    expect(orderIssueErrorKey(error)).toBe(ORDER_ISSUE_NETWORK_ERROR_KEY);
    expect(orderIssueErrorCode(error)).toBeNull();
  });

  it('a known backend code wins over the network flag', () => {
    const error = Object.assign(serviceError('ORDER_ISSUE_PHOTO_INVALID'), {
      isNetworkFailure: true,
    });
    expect(orderIssueErrorKey(error)).toBe('orderIssue.errors.ORDER_ISSUE_PHOTO_INVALID');
  });

  it.each([null, undefined, 'Network Error', 42])('%p is not a network failure', value => {
    expect(isNetworkFailure(value)).toBe(false);
  });
});

describe('cancelErrorKey', () => {
  it('maps CANCEL_WINDOW_CLOSED to its own message', () => {
    expect(cancelErrorKey(serviceError('CANCEL_WINDOW_CLOSED'))).toBe(
      'orders.cancelErrorWindowClosed',
    );
    expect(cancelErrorKey(axiosError('CANCEL_WINDOW_CLOSED'))).toBe(
      'orders.cancelErrorWindowClosed',
    );
    expect(cancelErrorCode(serviceError('CANCEL_WINDOW_CLOSED'))).toBe('CANCEL_WINDOW_CLOSED');
  });

  it.each([
    ['an unknown code', serviceError('ORDER_NOT_FOUND')],
    ['a report code', serviceError('ORDER_ISSUE_WINDOW_CLOSED')],
    ['no code', new Error('boom')],
    ['undefined', undefined],
  ])('falls back to the generic message for %s', (_label, error) => {
    expect(cancelErrorKey(error)).toBe('orders.cancelErrorGeneric');
    expect(cancelErrorCode(error)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Review round 2: API-wide report refusals and accurate cancel copy
// ---------------------------------------------------------------------------

/** What ordersService rethrows: the backend code and the HTTP status. */
const refused = (status: number, code?: string) =>
  Object.assign(new Error('server text'), { httpStatus: status }, code ? { code } : {});

describe('report refusals that are not report codes', () => {
  it.each([
    ['PAYLOAD_TOO_LARGE', 413, 'orderIssue.errors.photoTooLarge'],
    ['TOO_MANY_REQUESTS', 429, 'orderIssue.errors.tooManyAttempts'],
    ['FILE_UPLOAD_FAILED', 500, 'orderIssue.errors.uploadFailed'],
  ])('%s gets its own message', (code, status, key) => {
    expect(orderIssueErrorKey(refused(status, code))).toBe(key);
    expect(orderIssueErrorKey(serviceError(code))).toBe(key);
    expect(orderIssueErrorKey(axiosError(code))).toBe(key);
  });

  it.each([
    [413, 'orderIssue.errors.photoTooLarge'],
    [429, 'orderIssue.errors.tooManyAttempts'],
  ])('a %i with no code (a proxy page) still gets the right message', (status, key) => {
    expect(orderIssueErrorKey(refused(status))).toBe(key);
  });

  it.each([
    ['ACCESS_DENIED', 403],
    ['ORDER_NOT_FOUND', 404],
    [undefined, 500],
    [undefined, 502],
  ])('%s (%i) stays generic', (code, status) => {
    expect(orderIssueErrorKey(refused(status, code))).toBe(ORDER_ISSUE_GENERIC_ERROR_KEY);
  });

  it('a report code wins over the status', () => {
    expect(orderIssueErrorKey(refused(413, 'ORDER_ISSUE_PHOTO_INVALID'))).toBe(
      'orderIssue.errors.ORDER_ISSUE_PHOTO_INVALID',
    );
  });
});

describe('cancel refusals', () => {
  it.each([
    'ORDER_NOT_CANCELLABLE',
    'ORDER_OUT_FOR_DELIVERY',
    'CANCELLATION_WINDOW_CLOSED',
    'CONFLICT',
  ])('%s says the order can no longer be cancelled, not "check your connection"', code => {
    expect(cancelErrorKey(refused(400, code))).toBe(CANCEL_ERROR_NOT_CANCELLABLE_KEY);
    expect(cancelErrorKey(axiosError(code))).toBe(CANCEL_ERROR_NOT_CANCELLABLE_KEY);
    expect(isCancelRefusal(serviceError(code))).toBe(true);
  });

  it('a lost race answered with a bare 409 is a refusal too', () => {
    expect(cancelErrorKey(refused(409))).toBe(CANCEL_ERROR_NOT_CANCELLABLE_KEY);
    expect(isCancelRefusal(refused(409))).toBe(true);
  });

  it('CANCEL_WINDOW_CLOSED keeps its own message and is a refusal', () => {
    expect(cancelErrorKey(refused(400, 'CANCEL_WINDOW_CLOSED'))).toBe(
      'orders.cancelErrorWindowClosed',
    );
    expect(isCancelRefusal(serviceError('CANCEL_WINDOW_CLOSED'))).toBe(true);
  });

  it.each([
    ['a timeout', Object.assign(new Error('timeout'), { isNetworkFailure: true })],
    ['no connection', Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })],
  ])('only %s says "check your connection"', (_label, error) => {
    expect(cancelErrorKey(error)).toBe(CANCEL_ERROR_NETWORK_KEY);
    expect(isCancelRefusal(error)).toBe(false);
  });

  it.each([
    ['a 500', refused(500)],
    ['ACCESS_DENIED', refused(403, 'ACCESS_DENIED')],
  ])('%s gets the generic copy and is not a refusal', (_label, error) => {
    expect(cancelErrorKey(error)).toBe(CANCEL_ERROR_GENERIC_KEY);
    expect(isCancelRefusal(error)).toBe(false);
  });

  it('the generic copy no longer blames the connection', () => {
    expect(en.orders.cancelErrorGeneric).not.toMatch(/connection/i);
    expect(en.orders.cancelErrorNetwork).toMatch(/connection/i);
  });
});

/**
 * These API-wide codes are mapped in the app, not listed in @foodwaste/shared,
 * so the backend's parity spec does not see them. A declaration check against
 * the backend catalog source: a code renamed there fails here instead of
 * silently falling back to the generic copy.
 */
describe('the API-wide codes the app maps exist in the backend catalog', () => {
  const catalog = readFileSync(
    join(__dirname, '../../../../../../food-waste-backend/src/common/errors/catalog/en.ts'),
    'utf8',
  );
  const declared = (code: string) => new RegExp(`^\\s+${code}:`, 'm').test(catalog);

  it.each([...ORDER_ISSUE_API_ERRORS.map(entry => entry.code), ...CANCEL_NOT_CANCELLABLE_CODES])(
    '%s',
    code => {
      expect(declared(code)).toBe(true);
    },
  );

  it('the check can fail (a made-up code is not found)', () => {
    expect(declared('NOT_A_REAL_CODE_XYZ')).toBe(false);
  });
});
