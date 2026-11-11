import { Secret, TOTP } from 'otpauth';

import { toBase32 } from '../mfa.service';

/**
 * The two-step secret is shown as base32 and the authenticator app decodes it
 * by RFC 4648. A wrong encoder still round-trips through the server (it stores
 * the string it showed), so only known answers prove the key the user types
 * is the 160-bit secret that was drawn.
 */
describe('toBase32 (RFC 4648 section 10 test vectors, no padding)', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('"%s" encodes as "%s"', (input, expected) => {
    expect(toBase32(Buffer.from(input, 'ascii'))).toBe(expected);
  });

  it('20 bytes give the 32-character key, and a code made from it is the one the raw secret makes', () => {
    const secret = Buffer.from('12345678901234567890', 'ascii');
    const key = toBase32(secret);

    expect(key).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const timestamp = 59_000;
    expect(TOTP.generate({ secret: Secret.fromBase32(key), timestamp })).toBe(
      TOTP.generate({ secret: new Secret({ buffer: new Uint8Array(secret).buffer }), timestamp }),
    );
    // RFC 6238 Appendix B, SHA-1 at T=59: 94287082, six digits.
    expect(TOTP.generate({ secret: Secret.fromBase32(key), timestamp })).toBe('287082');
  });
});
