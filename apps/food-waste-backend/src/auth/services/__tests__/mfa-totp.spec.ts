import { Secret, TOTP } from 'otpauth';

import { MFA_ISSUER, TOTP_WINDOW, otpauthUrlFor, totpMatches } from '../mfa.service';

/**
 * The TOTP check after speakeasy (R2, `.claude/work/merchant-signup-followups.md`,
 * ADR 0005): every secret stored before keeps working, one 30-second step
 * either side of now is accepted (RFC 6238 section 5.2), two are not.
 *
 * The secret is what speakeasy's settings produced: 20 bytes (160 bits, RFC
 * 4226 section 4) in RFC 4648 base32 without padding. These 20 bytes are the
 * RFC 6238 Appendix B SHA-1 seed, so the codes below are the RFC's own
 * answers (last six digits), not values this library computed.
 */
const RFC_6238_SHA1_SEED = '12345678901234567890';
const SPEAKEASY_SECRET = Secret.fromLatin1(RFC_6238_SHA1_SEED).base32;
const STEP_MS = 30_000;

describe('totpMatches', () => {
  it('stays at one step either side of now', () => {
    expect(TOTP_WINDOW).toBe(1);
  });

  it.each([
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
  ])('accepts the RFC 6238 Appendix B code at T=%i (%s)', (seconds, code) => {
    expect(totpMatches(SPEAKEASY_SECRET, code, seconds * 1000)).toBe(true);
  });

  describe('a secret made with the old speakeasy settings, around T=1234567890', () => {
    const now = 1_234_567_890 * 1000;
    const codeAt = (steps: number): string =>
      TOTP.generate({
        secret: Secret.fromBase32(SPEAKEASY_SECRET),
        timestamp: now + steps * STEP_MS,
      });

    it('the codes of the five steps around now are distinct (so the cases below mean what they say)', () => {
      expect(new Set([-2, -1, 0, 1, 2].map(codeAt)).size).toBe(5);
      expect(codeAt(0)).toBe('005924');
    });

    it.each([-1, 0, 1])('accepts the code of step %i', steps => {
      expect(totpMatches(SPEAKEASY_SECRET, codeAt(steps), now)).toBe(true);
    });

    it.each([-2, 2])('refuses the code of step %i', steps => {
      expect(totpMatches(SPEAKEASY_SECRET, codeAt(steps), now)).toBe(false);
    });
  });

  describe('every base32 shape stored before keeps verifying', () => {
    const now = 1_234_567_890 * 1000;
    const codeOf = (secret: string): string =>
      TOTP.generate({ secret: Secret.fromBase32(secret), timestamp: now });

    it.each([
      // speakeasy `generateSecret({ length: 32 }).base32` in the first flow: 32 bytes, 52 characters.
      ['a 52-character secret (32 bytes)', 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA'],
      ['a lower-case secret', SPEAKEASY_SECRET.toLowerCase()],
      ['a secret with = padding', `${SPEAKEASY_SECRET.slice(0, 30)}======`],
    ])('%s', (_label, secret) => {
      expect(Secret.fromBase32(secret).bytes.length).toBeGreaterThan(0);
      expect(totpMatches(secret, codeOf(secret), now)).toBe(true);
    });
  });

  it('refuses an empty secret, even with the code of the empty key (otpauth would accept it)', () => {
    const now = 1_234_567_890 * 1000;
    const emptyKeyCode = TOTP.generate({ secret: Secret.fromBase32(''), timestamp: now });
    expect(
      TOTP.validate({ token: emptyKeyCode, secret: Secret.fromBase32(''), timestamp: now }),
    ).toBe(0);
    expect(totpMatches('', emptyKeyCode, now)).toBe(false);
    expect(totpMatches('======', emptyKeyCode, now)).toBe(false);
  });

  it.each([
    ['a secret that is not base32', 'not base32!', '005924'],
    ['a code of the wrong length', SPEAKEASY_SECRET, '05924'],
    ['a code with letters', SPEAKEASY_SECRET, '00592a'],
    ['an empty code', SPEAKEASY_SECRET, ''],
  ])('refuses %s', (_label, secret, code) => {
    expect(totpMatches(secret, code, 1_234_567_890 * 1000)).toBe(false);
  });

  it('checks against the current time when none is given', () => {
    const code = TOTP.generate({ secret: Secret.fromBase32(SPEAKEASY_SECRET) });
    expect(totpMatches(SPEAKEASY_SECRET, code)).toBe(true);
  });
});

describe('otpauthUrlFor', () => {
  it('keeps the label speakeasy wrote, and says the issuer and the RFC 6238 defaults', () => {
    const url = otpauthUrlFor(SPEAKEASY_SECRET, 'amel@example.com');

    expect(url.startsWith('otpauth://totp/Too%20Fresh%20To%20Waste%3Aamel%40example.com?')).toBe(
      true,
    );
    const parsed = new URL(url);
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      issuer: MFA_ISSUER,
      secret: SPEAKEASY_SECRET,
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
    expect(MFA_ISSUER).toBe('Too Fresh To Waste');
  });

  it('encodes an email with characters a URL reserves', () => {
    const url = otpauthUrlFor(SPEAKEASY_SECRET, 'a+b&c@example.com');
    expect(decodeURIComponent(new URL(url).pathname)).toBe('/Too Fresh To Waste:a+b&c@example.com');
  });
});
