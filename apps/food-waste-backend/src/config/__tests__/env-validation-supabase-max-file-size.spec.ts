/**
 * SUPABASE_MAX_FILE_SIZE_MB is the largest file the storage service keeps
 * (`SupabaseStorageService.maxFileSizeMb`), and the number the prize form and
 * every FILE_TOO_LARGE message name. A value that is not a positive number
 * must stop the boot: unread, `0` refused every upload and `abc` let every
 * size through (NaN compares false).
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

describe('SUPABASE_MAX_FILE_SIZE_MB', () => {
  it.each([
    ['unset', {}],
    ['empty, as an unfilled dashboard field is', { SUPABASE_MAX_FILE_SIZE_MB: '' }],
  ])('defaults to 10 when %s', (_label, env) => {
    const { value, error } = validate(env);

    expect(error).toBeUndefined();
    expect(value.SUPABASE_MAX_FILE_SIZE_MB).toBe(10);
  });

  it.each([
    ['5', 5],
    ['2.5', 2.5],
  ])('coerces %p to a number', (raw, expected) => {
    const { value, error } = validate({ SUPABASE_MAX_FILE_SIZE_MB: raw });

    expect(error).toBeUndefined();
    expect(value.SUPABASE_MAX_FILE_SIZE_MB).toBe(expected);
  });

  it.each(['0', '-1', 'abc', '10MB'])('rejects %p at boot', raw => {
    const { error } = validate({ SUPABASE_MAX_FILE_SIZE_MB: raw });

    expect(error?.message).toContain('SUPABASE_MAX_FILE_SIZE_MB');
  });
});
