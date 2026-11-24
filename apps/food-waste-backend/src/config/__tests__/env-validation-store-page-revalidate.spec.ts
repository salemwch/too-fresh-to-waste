/**
 * STORE_PAGE_REVALIDATE_SECRET is the bearer the API sends the website's
 * `/api/revalidate/store`, which drops a hidden store's public page at once.
 * Unset (or empty, as an unfilled dashboard field is) the API makes no call and
 * the page expires after five minutes; set, it must be long enough to be a
 * secret, the same floor the website applies, or the boot stops.
 */
import { randomBytes } from 'node:crypto';

import { STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH } from '@foodwaste/shared';

import { envValidationSchema } from '../env.validation';

const BASE = {
  DATABASE_URL: 'mongodb://localhost:27017/foodwaste',
  JWT_SECRET: randomBytes(48).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(48).toString('hex'),
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
  BACKEND_URL: 'http://localhost:3000',
  FRONTEND_URL: 'http://localhost:3001',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate({ ...BASE, ...env }, { allowUnknown: true, abortEarly: false });

describe('STORE_PAGE_REVALIDATE_SECRET', () => {
  it.each([
    ['unset', {}],
    ['empty', { STORE_PAGE_REVALIDATE_SECRET: '' }],
    ['exactly the minimum length', { STORE_PAGE_REVALIDATE_SECRET: 'a'.repeat(32) }],
  ])('is accepted %s', (_label, env) => {
    expect(validate(env).error).toBeUndefined();
  });

  it('shares its floor with the website', () => {
    expect(STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH).toBe(32);
  });

  it('stops the boot when it is too short to be a secret', () => {
    const { error } = validate({ STORE_PAGE_REVALIDATE_SECRET: 'a'.repeat(31) });

    expect(error?.message).toContain('STORE_PAGE_REVALIDATE_SECRET');
  });
});

describe('STORE_PAGE_REVALIDATE_SECRET is counted trimmed, as the service and the website count it', () => {
  it('refuses a secret that is long enough only with its surrounding spaces', () => {
    const padded = `  ${'a'.repeat(STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH - 1)}  `;

    expect(validate({ STORE_PAGE_REVALIDATE_SECRET: padded }).error?.message).toContain(
      'STORE_PAGE_REVALIDATE_SECRET',
    );
  });

  it('reads only spaces as unset', () => {
    expect(validate({ STORE_PAGE_REVALIDATE_SECRET: '   ' }).error).toBeUndefined();
  });
});

describe('WEB_FRONTEND_URL', () => {
  it.each([
    ['development', 'http://localhost:3001', true],
    ['production', 'https://www.toofreshtowaste.com', true],
    ['production', '', true],
    ['production', 'http://www.toofreshtowaste.com', false],
    ['production', 'not a url', false],
  ])('in %s, %j is accepted: %s', (NODE_ENV, WEB_FRONTEND_URL, ok) => {
    const { error } = validate({ NODE_ENV, WEB_FRONTEND_URL });
    const aboutIt = error?.details.some(d => d.path[0] === 'WEB_FRONTEND_URL') ?? false;

    expect(aboutIt).toBe(!ok);
  });
});
