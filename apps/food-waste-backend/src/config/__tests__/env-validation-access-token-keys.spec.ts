/**
 * The ES256 access-token key pair (audit F-07) is checked at boot: a pasted
 * pair with a missing half, the wrong curve or keys from two different pairs
 * must stop the app with a readable message, not fail at the first login.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';

import { envValidationSchema } from '../env.validation';

const BASE = {
  DATABASE_URL: 'mongodb://localhost:27017/foodwaste',
  // Random per run: the schema rejects low-entropy secrets.
  JWT_SECRET: randomBytes(48).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(48).toString('hex'),
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
  BACKEND_URL: 'http://localhost:3000',
  FRONTEND_URL: 'http://localhost:3001',
};

const pair = () =>
  generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate({ ...BASE, ...env }, { allowUnknown: true, abortEarly: false });

describe('access-token key pair in env validation', () => {
  it('is optional, and the legacy HS256 window is closed by default', () => {
    const { value, error } = validate({});

    expect(error).toBeUndefined();
    expect(value.JWT_ACCEPT_LEGACY_HS256).toBe(false);
  });

  it('accepts a matching P-256 pair, and coerces the legacy switch', () => {
    const { privateKey, publicKey } = pair();
    const { value, error } = validate({
      JWT_ACCESS_PRIVATE_KEY: privateKey,
      JWT_ACCESS_PUBLIC_KEY: publicKey,
      JWT_ACCEPT_LEGACY_HS256: 'false',
    });

    expect(error).toBeUndefined();
    expect(value.JWT_ACCEPT_LEGACY_HS256).toBe(false);
  });

  it('treats empty dashboard fields as unset', () => {
    const { error } = validate({ JWT_ACCESS_PRIVATE_KEY: '', JWT_ACCESS_PUBLIC_KEY: '' });

    expect(error).toBeUndefined();
  });

  it.each([
    [
      'only one half of the pair',
      () => ({ JWT_ACCESS_PRIVATE_KEY: pair().privateKey }),
      /set together/,
    ],
    [
      'keys from two different pairs',
      () => ({
        JWT_ACCESS_PRIVATE_KEY: pair().privateKey,
        JWT_ACCESS_PUBLIC_KEY: pair().publicKey,
      }),
      /does not belong/,
    ],
    [
      'a value that is not a key',
      () => ({ JWT_ACCESS_PRIVATE_KEY: 'paste-error', JWT_ACCESS_PUBLIC_KEY: pair().publicKey }),
      /not a valid PEM/,
    ],
  ])('stops the boot on %s', (_label, env, message) => {
    const { error } = validate(env());

    expect(error?.message).toMatch(message);
  });
});
