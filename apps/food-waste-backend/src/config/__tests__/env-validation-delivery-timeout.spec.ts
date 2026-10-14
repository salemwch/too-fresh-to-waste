/**
 * DRIVER_DELIVERY_TIMEOUT_MINUTES sets how long a driver may hold an assigned
 * delivery before it is released. Both the delayed job and the sweep read it,
 * so a value that is not a positive whole number must fail at boot rather than
 * release orders early (0) or never (NaN).
 */
import { randomBytes } from 'node:crypto';

import { envValidationSchema } from '../env.validation';

/** The keys the schema requires in every environment, so each case tests this variable alone. */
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

describe('DRIVER_DELIVERY_TIMEOUT_MINUTES', () => {
  it.each([
    ['unset', {}],
    ['empty, as an unfilled dashboard field is', { DRIVER_DELIVERY_TIMEOUT_MINUTES: '' }],
  ])('defaults to 60 when %s', (_label, env) => {
    const { value, error } = validate(env);

    expect(error).toBeUndefined();
    expect(value.DRIVER_DELIVERY_TIMEOUT_MINUTES).toBe(60);
  });

  it('coerces a configured value to a number', () => {
    const { value, error } = validate({ DRIVER_DELIVERY_TIMEOUT_MINUTES: '45' });

    expect(error).toBeUndefined();
    expect(value.DRIVER_DELIVERY_TIMEOUT_MINUTES).toBe(45);
  });

  it.each(['0', '-5', '1.5', 'abc'])('rejects %p at boot', raw => {
    const { error } = validate({ DRIVER_DELIVERY_TIMEOUT_MINUTES: raw });

    expect(error?.message).toContain('DRIVER_DELIVERY_TIMEOUT_MINUTES');
  });
});
