/**
 * CAPTCHA_ENABLED is read as configService.get<boolean>(). Undeclared, the
 * environment's "false" reached the app as the string "false", which is
 * truthy: production logged "CaptchaService initialized - Enabled: true" and
 * no value of the variable could switch it off. Declared, Joi coerces it.
 */

import { randomBytes } from 'node:crypto';

import { envValidationSchema } from '../env.validation';

/** The keys the schema requires in every environment, so each case tests CAPTCHA_ENABLED alone. */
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

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate({ ...BASE, ...env }, { allowUnknown: true, abortEarly: false });

describe('CAPTCHA_ENABLED', () => {
  it.each([
    ['false', false],
    ['FALSE', false],
    ['true', true],
  ])('coerces %p to the boolean %p', (raw, expected) => {
    const { value, error } = validate({ CAPTCHA_ENABLED: raw });

    expect(error).toBeUndefined();
    expect(value.CAPTCHA_ENABLED).toBe(expected);
  });

  it('is off when unset', () => {
    const { value, error } = validate({});

    expect(error).toBeUndefined();
    expect(value.CAPTCHA_ENABLED).toBe(false);
  });

  it('refuses a value that is not a boolean, rather than guessing', () => {
    const { error } = validate({ CAPTCHA_ENABLED: 'maybe' });

    expect(error?.message).toMatch(/CAPTCHA_ENABLED/);
  });
});
