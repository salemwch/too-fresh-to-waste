import { envValidationSchema } from '../../../config/env.validation';
import {
  KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES,
  paymentExpiresAtFor,
} from '../payment-timeout.constant';

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const MIN = 60_000;

describe('payment window', () => {
  it('is 10 minutes by default (owner, 2026-10-22: "around 5-10 minutes")', () => {
    expect(KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES).toBe(10);
  });

  it('the env validation supplies the same default when the variable is unset', () => {
    const { value } = envValidationSchema.validate({}, { allowUnknown: true, abortEarly: false });
    expect((value as Record<string, unknown>)['KONNECT_PAYMENT_TIMEOUT_MINUTES']).toBe(
      KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES,
    );
  });

  it.each([
    ['the order expires long after the window', 3 * 60, 10, NOW + 10 * MIN],
    ['the order expires inside the window', 4, 10, NOW + 4 * MIN],
    ['the order expires exactly when the window would end', 10, 10, NOW + 10 * MIN],
    ['a 60-minute window on an order expiring in 30', 30, 60, NOW + 30 * MIN],
  ])('%s', (_label, expiresInMinutes, timeoutMinutes, expected) => {
    const end = paymentExpiresAtFor(NOW, timeoutMinutes, new Date(NOW + expiresInMinutes * MIN));
    expect(end.getTime()).toBe(expected);
  });
});
