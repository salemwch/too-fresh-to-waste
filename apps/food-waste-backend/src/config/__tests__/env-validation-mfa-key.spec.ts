import { randomBytes } from 'crypto';

import { MFA_DEVELOPMENT_KEY, parseMfaSecretsAtRest } from '../../auth/utils/mfa-secret-vault';
import { envValidationSchema } from '../env.validation';

/**
 * MFA_ENCRYPTION_KEY (R1, `.claude/work/merchant-signup-followups.md`): the
 * key two-step secrets are encrypted and their backup codes peppered with.
 * Required wherever the public development key is not allowed (production,
 * staging), always 32 bytes of base64, and never the development key there.
 */
const key = (): string => randomBytes(32).toString('base64');

const baseEnv = {
  DATABASE_URL: 'mongodb://user:pass@localhost:27017/foodwaste',
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@example.com',
  BACKEND_URL: 'http://localhost:3000',
  FRONTEND_URL: 'http://localhost:3001',
  JWT_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
};

const validate = (overrides: Record<string, unknown> = {}) =>
  envValidationSchema.validate({ ...baseEnv, ...overrides }, { allowUnknown: true });

/** Only the MFA key's own errors: the production fixtures here omit unrelated secrets. */
const mfaErrorsOf = (overrides: Record<string, unknown>): string[] => {
  const { error } = envValidationSchema.validate(
    { ...baseEnv, ...overrides },
    { allowUnknown: true, abortEarly: false },
  );
  return (error?.details ?? [])
    .map(detail => detail.message)
    .filter(message => message.includes('MFA_ENCRYPTION_KEY'));
};

describe('envValidationSchema - MFA_ENCRYPTION_KEY', () => {
  it.each(['production', 'staging'])('is required in %s', nodeEnv => {
    expect(mfaErrorsOf({ NODE_ENV: nodeEnv })).toEqual([
      expect.stringMatching(/MFA_ENCRYPTION_KEY is required.*openssl rand -base64 32/),
    ]);
  });

  it('is accepted in production as 32 random bytes of base64', () => {
    expect(mfaErrorsOf({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: key() })).toEqual([]);
  });

  it.each(['development', 'test'])('may be absent in %s (the development key is used)', nodeEnv => {
    expect(validate({ NODE_ENV: nodeEnv }).error).toBeUndefined();
  });

  it('may be absent when NODE_ENV is unset (it defaults to development)', () => {
    expect(validate().error).toBeUndefined();
  });

  it.each([
    ['16 bytes', randomBytes(16).toString('base64')],
    ['33 bytes', randomBytes(33).toString('base64')],
    ['hex instead of base64', randomBytes(32).toString('hex')],
    ['base64url characters', key().replace(/[+/]/g, '-').replace(/^./, '_')],
    ['no padding', key().slice(0, 43)],
  ])('refuses %s, in production and in development alike', (_label, value) => {
    for (const nodeEnv of ['production', 'development']) {
      expect(mfaErrorsOf({ NODE_ENV: nodeEnv, MFA_ENCRYPTION_KEY: value })).toEqual([
        expect.stringMatching(/MFA_ENCRYPTION_KEY must be 32 random bytes in base64/),
      ]);
    }
  });

  it.each(['production', 'staging'])('refuses the public development key in %s', nodeEnv => {
    expect(mfaErrorsOf({ NODE_ENV: nodeEnv, MFA_ENCRYPTION_KEY: MFA_DEVELOPMENT_KEY })).toEqual([
      expect.stringMatching(/MFA_ENCRYPTION_KEY is the public development key/),
    ]);
  });

  it('allows the development key in development', () => {
    expect(
      validate({ NODE_ENV: 'development', MFA_ENCRYPTION_KEY: MFA_DEVELOPMENT_KEY }).error,
    ).toBeUndefined();
  });

  it('takes an optional previous key, held to the same format', () => {
    expect(
      mfaErrorsOf({
        NODE_ENV: 'production',
        MFA_ENCRYPTION_KEY: key(),
        MFA_ENCRYPTION_KEY_PREVIOUS: key(),
      }),
    ).toEqual([]);
    expect(
      mfaErrorsOf({
        NODE_ENV: 'production',
        MFA_ENCRYPTION_KEY: key(),
        MFA_ENCRYPTION_KEY_PREVIOUS: 'not-a-key',
      }),
    ).toEqual([
      expect.stringMatching(/MFA_ENCRYPTION_KEY_PREVIOUS must be 32 random bytes in base64/),
    ]);
  });

  it('never echoes the key in an error', () => {
    const value = randomBytes(16).toString('base64');
    const errors = mfaErrorsOf({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: value });
    expect(errors).toHaveLength(1);
    expect(errors.join('\n')).not.toContain(value);
  });
});

describe('envValidationSchema - MFA_SECRETS_AT_REST', () => {
  const valueOf = (raw: unknown): unknown => {
    const { error, value } = validate({ NODE_ENV: 'test', MFA_SECRETS_AT_REST: raw });
    expect(error).toBeUndefined();
    return (value as Record<string, unknown>)['MFA_SECRETS_AT_REST'];
  };

  it('is off when unset: the legacy form is written until the owner turns it on', () => {
    const { value } = validate({ NODE_ENV: 'test' });
    expect((value as Record<string, unknown>)['MFA_SECRETS_AT_REST']).toBe(false);
  });

  it.each([
    ['false', false],
    ['true', true],
  ])('"%s" arrives as the boolean %p (an undeclared "false" is a truthy string)', (raw, on) => {
    expect(valueOf(raw)).toBe(on);
  });

  it.each(['yes', '1', 'on'])('refuses %p', raw => {
    expect(validate({ NODE_ENV: 'test', MFA_SECRETS_AT_REST: raw }).error?.message).toMatch(
      /MFA_SECRETS_AT_REST/,
    );
  });

  // The release step reads process.env through parseMfaSecretsAtRest; the app
  // reads what this schema made of the same string. They must agree on every
  // value, or the step converts while the app does not boot (E4).
  it.each(['', ' ', 'true', ' true ', 'TRUE', 'True', 'false', ' false', 'FALSE'])(
    '%p means what the release step reads it as',
    raw => {
      expect(valueOf(raw)).toBe(parseMfaSecretsAtRest(raw));
    },
  );
});
