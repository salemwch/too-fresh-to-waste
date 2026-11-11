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

describe('a business typed by hand', () => {
  const validation = (status: number, errors: { field: string; message: string }[]) => ({
    response: { status, data: { code: 'VALIDATION_FAILED', message: 'Not valid.', errors } },
  });

  it('LOCATION_OUTSIDE_TUNISIA is the pin, by its code (the page has its own copy)', () => {
    expect(signupFailure(refusal(400, 'LOCATION_OUTSIDE_TUNISIA'))).toEqual({
      kind: 'location',
      code: 'LOCATION_OUTSIDE_TUNISIA',
    });
  });

  it('business fields of a validation refusal land on the form fields, first message per field', () => {
    expect(
      signupFailure(
        validation(400, [
          { field: 'businessInfo.name', message: 'Name too short.' },
          { field: 'businessInfo.formattedAddress', message: 'Street needed.' },
          { field: 'businessInfo.addressComponents.city', message: 'City too short.' },
          { field: 'businessInfo.latitude', message: 'Bad latitude.' },
          { field: 'businessInfo.longitude', message: 'Bad longitude.' },
          { field: 'businessInfo.establishmentType', message: 'Pick a type.' },
          { field: 'phoneNumber', message: 'Not a business field.' },
        ]),
      ),
    ).toEqual({
      kind: 'business-fields',
      fields: {
        name: 'Name too short.',
        street: 'Street needed.',
        city: 'City too short.',
        pin: 'Bad latitude.',
        type: 'Pick a type.',
      },
    });
  });

  // The API's city rule sits on the `addressComponents` property itself, so a
  // missing or one-letter city comes back as `businessInfo.addressComponents`.
  it.each(['businessInfo.addressComponents', 'businessInfo.addressComponents.city'])(
    'a city refusal reported as %s lands on the city field',
    field => {
      expect(signupFailure(validation(400, [{ field, message: 'City too short.' }]))).toEqual({
        kind: 'business-fields',
        fields: { city: 'City too short.' },
      });
    },
  );

  it('a validation refusal naming no business field stays a plain refusal', () => {
    expect(signupFailure(validation(400, [{ field: 'email', message: 'Bad email.' }]))).toEqual({
      kind: 'other',
      message: 'Not valid.',
    });
  });

  it('a field outside businessInfo with the same name is not a business field', () => {
    expect(signupFailure(validation(400, [{ field: 'name', message: 'x' }]))).toEqual({
      kind: 'other',
      message: 'Not valid.',
    });
  });

  it('a 5xx is never read for a location or fields', () => {
    expect(signupFailure(refusal(500, 'LOCATION_OUTSIDE_TUNISIA'))).toEqual({
      kind: 'other',
      message: null,
    });
    expect(
      signupFailure(validation(500, [{ field: 'businessInfo.name', message: 'stack' }])),
    ).toEqual({ kind: 'other', message: null });
  });
});
