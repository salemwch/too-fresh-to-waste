/**
 * The app opens from Konnect's return link only if the link's scheme is one the
 * phone has registered. The backend reads its scheme from two places, the
 * `MOBILE_DEEP_LINK` default in the env schema and the fallback in
 * KonnectOrderService, and both must stay equal to the shared
 * `MOBILE_APP_SCHEME` the app registers (mobile `linking.test.ts` checks the
 * native files against the same constant). A link with an unknown scheme does
 * nothing: no error, no app.
 */

import { MOBILE_APP_SCHEME } from '@foodwaste/shared';

import { envValidationSchema } from '../../config/env.validation';
import { KonnectOrderService } from '../services/konnect-order.service';

import type { ConfigService } from '@nestjs/config';

/** The keys the schema requires outside production, so only the default is under test. */
const ENV_BASE = {
  NODE_ENV: 'development',
  DATABASE_URL: 'mongodb://localhost:27017/test',
  JWT_SECRET: '0123456789abcdef'.repeat(4), // gitleaks:allow - test-only env-validation value
  JWT_REFRESH_SECRET: 'fedcba9876543210'.repeat(4), // gitleaks:allow - test-only env-validation value
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
  BACKEND_URL: 'http://localhost:3000',
  FRONTEND_URL: 'http://localhost:3001',
};

const ORDER_ID = '65f0000000000000000000a1';

/** What the service sends Konnect as the return links for one order. */
const returnUrlsFor = async (config: Record<string, unknown>) => {
  const initPayment = jest.fn().mockRejectedValue(new Error('stop after the call'));
  const service = new KonnectOrderService(
    { initPayment } as never,
    {
      get: (key: string, fallback?: unknown) => config[key] ?? fallback,
    } as unknown as ConfigService,
    {} as never,
    { findByIdAndUpdate: jest.fn().mockResolvedValue({}) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { emit: jest.fn() } as never,
  );
  await service
    .initOrderPayment({ _id: ORDER_ID, orderNumber: 'ORD-1', pricing: { total: 12 } } as never, {
      firstName: 'A',
      lastName: 'B',
      email: 'a@test.local',
    })
    .catch(() => undefined);
  const options = initPayment.mock.calls[0]?.[1] as { successUrl: string; failUrl: string };
  return options;
};

describe('the backend uses the shared app scheme', () => {
  it('the MOBILE_DEEP_LINK default in the env schema is MOBILE_APP_SCHEME', () => {
    const { value, error } = envValidationSchema.validate(ENV_BASE, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeUndefined();
    expect((value as Record<string, unknown>)['MOBILE_DEEP_LINK']).toBe(MOBILE_APP_SCHEME);
  });

  it('an explicit MOBILE_DEEP_LINK is kept, so the default is the only coupling', () => {
    const { value } = envValidationSchema.validate(
      { ...ENV_BASE, MOBILE_DEEP_LINK: 'other' },
      { allowUnknown: true },
    );
    expect((value as Record<string, unknown>)['MOBILE_DEEP_LINK']).toBe('other');
  });

  it.each([
    ['the config carries no MOBILE_DEEP_LINK (the service fallback)', {}],
    ['the config carries the env schema default', { MOBILE_DEEP_LINK: MOBILE_APP_SCHEME }],
  ])('Konnect return links open the app when %s', async (_label, config) => {
    const { successUrl, failUrl } = await returnUrlsFor({
      FEATURE_ONLINE_PAYMENT: 'true',
      ...config,
    });

    expect(successUrl).toBe(`${MOBILE_APP_SCHEME}://order-payment-success?orderId=${ORDER_ID}`);
    expect(failUrl).toBe(`${MOBILE_APP_SCHEME}://order-payment-failed?orderId=${ORDER_ID}`);
  });
});
