/**
 * Every code a merchant sign-up can be refused with lands in one place, and
 * a server failure never puts its own text in front of the merchant.
 */
import { signupFailure } from '../signup-failure';

const refusal = (status: number, code: string | undefined, message = 'Server says so.') => ({
  response: { status, data: code === undefined ? { message } : { code, message } },
});

describe.each([
  ['INVALID_PHONE', 400, { kind: 'phone', message: 'Server says so.' }],
  ['PHONE_ALREADY_REGISTERED', 409, { kind: 'phone', message: 'Server says so.' }],
  ['LOCATION_ALREADY_REGISTERED', 409, { kind: 'business', message: 'Server says so.' }],
  ['GOOGLE_TOKEN_INVALID', 401, { kind: 'reauth' }],
  ['GOOGLE_ACCOUNT_EXISTS', 409, { kind: 'account', message: 'Server says so.' }],
  ['EMAIL_ALREADY_REGISTERED', 409, { kind: 'account', message: 'Server says so.' }],
  ['USER_ALREADY_EXISTS', 409, { kind: 'account', message: 'Server says so.' }],
  [
    'GOOGLE_SIGN_IN_UNAVAILABLE',
    403,
    { kind: 'use-email', message: 'Server says so.', switchesChanged: true },
  ],
  [
    'GOOGLE_SIGNUP_UNAVAILABLE',
    403,
    { kind: 'use-email', message: 'Server says so.', switchesChanged: true },
  ],
  [
    'GOOGLE_EMAIL_UNVERIFIED',
    401,
    { kind: 'use-email', message: 'Server says so.', switchesChanged: false },
  ],
  [
    'GOOGLE_EMAIL_MISSING',
    401,
    { kind: 'use-email', message: 'Server says so.', switchesChanged: false },
  ],
  ['SIGNUPS_PAUSED', 403, { kind: 'paused', message: 'Server says so.' }],
  ['ACCOUNT_SUSPENDED', 401, { kind: 'other', message: 'Server says so.' }],
])('%s', (code, status, expected) => {
  it('is routed to its place with the server’s words', () => {
    expect(signupFailure(refusal(status, code))).toEqual(expected);
  });
});

it('a 5xx keeps its text away from the merchant, even with a code', () => {
  expect(signupFailure(refusal(500, 'INTERNAL_ERROR', 'TypeError: x is undefined'))).toEqual({
    kind: 'other',
    message: null,
  });
});

it('a 5xx with a known code is still routed, without the text', () => {
  expect(signupFailure(refusal(503, 'INVALID_PHONE', 'stack'))).toEqual({
    kind: 'phone',
    message: null,
  });
});

it('a body with no code (a proxy page) gives no message', () => {
  expect(signupFailure(refusal(502, undefined, '<html>Bad gateway</html>'))).toEqual({
    kind: 'other',
    message: null,
  });
});

it.each([
  ['no response at all (offline)', new Error('Network Error')],
  ['nothing thrown but undefined', undefined],
  ['null', null],
])('%s gives no message', (_label, error) => {
  expect(signupFailure(error)).toEqual({ kind: 'other', message: null });
});
