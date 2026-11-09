import { googleTokenFailure } from '../google-token-failure';

/**
 * The messages google-auth-library 10.7.0 throws from verifyIdToken
 * (`build/src/auth/oauth2client.js`), each with the secret part it carries.
 */
const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJlbWFpbCI6ImFAYi5jbyJ9.c2ln';
const PAYLOAD = JSON.stringify({ email: 'amel@example.com', nonce: 'n0nce' });

describe('googleTokenFailure', () => {
  it.each([
    [`Wrong number of segments in token: ${JWT}`, 'malformed'],
    [`Can't parse token envelope: ${JWT}`, 'malformed'],
    [`Can't parse token payload: ${JWT}`, 'malformed'],
    [`No pem found for envelope: ${PAYLOAD}`, 'signature'],
    [`Invalid token signature: ${JWT}`, 'signature'],
    [`No issue time in token: ${PAYLOAD}`, 'lifetime'],
    [`No expiration time in token: ${PAYLOAD}`, 'lifetime'],
    ['iat field using invalid format', 'lifetime'],
    ['exp field using invalid format', 'lifetime'],
    [`Expiration time too far in future: ${PAYLOAD}`, 'lifetime'],
    [`Token used too early, 2 > 1: ${PAYLOAD}`, 'not-yet-valid'],
    [`Token used too late, 2 > 1: ${PAYLOAD}`, 'expired'],
    [`Invalid issuer, expected one of [x], but got y: ${PAYLOAD}`, 'issuer'],
    ['Wrong recipient, payload audience != requiredAudience', 'audience'],
    ['socket hang up', 'unknown'],
  ])('%s -> %s', (message, reason) => {
    expect(googleTokenFailure(new Error(message))).toBe(reason);
  });

  it('reads only the start of the message: a reason quoted later is not matched', () => {
    expect(googleTokenFailure(new Error(`fetch failed: Invalid token signature: ${JWT}`))).toBe(
      'unknown',
    );
  });

  it.each([['a string'], [undefined], [{ message: 'Token used too late' }]])(
    'something thrown that is not an Error (%p): unknown',
    thrown => {
      expect(googleTokenFailure(thrown)).toBe('unknown');
    },
  );
});
