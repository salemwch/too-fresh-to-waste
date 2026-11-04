/**
 * The copy under the driver's code field for each way the delivery can be
 * refused. Errors are built the way axios rejects them (the API error body
 * under `response.data`), and the keys are checked in all three locales.
 */

import { DELIVERY_CODE_ERROR_CODES } from '@foodwaste/shared';

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { DELIVERY_FAILED_KEY, deliveryErrorKey } from '../deliveryCodeErrors';

const axiosError = (status: number, code?: string) => ({
  isAxiosError: true,
  response: {
    status,
    data: {
      statusCode: status,
      ...(code !== undefined ? { code } : {}),
      message: 'server wording',
      errorId: 'err-1',
    },
  },
});

describe('deliveryErrorKey', () => {
  it.each([
    ['a wrong code (400)', axiosError(400, 'DELIVERY_CODE_INVALID'), 'driver.deliveryCodeInvalid'],
    ['a locked order (403)', axiosError(403, 'DELIVERY_LOCKED'), 'driver.deliveryLocked'],
    ['another 403 (not this driver)', axiosError(403, 'ACCESS_DENIED'), DELIVERY_FAILED_KEY],
    [
      'a 409 (the order moved on)',
      axiosError(409, 'INVALID_STATUS_TRANSITION'),
      DELIVERY_FAILED_KEY,
    ],
    ['a 500 with no code', axiosError(500), DELIVERY_FAILED_KEY],
    ['no connection', { message: 'Network Error', code: 'ERR_NETWORK' }, DELIVERY_FAILED_KEY],
    ['nothing at all', undefined, DELIVERY_FAILED_KEY],
  ])('%s', (_label, error, key) => {
    expect(deliveryErrorKey(error)).toBe(key);
  });

  it('maps every shared delivery code to its own copy, never the generic one', () => {
    for (const code of DELIVERY_CODE_ERROR_CODES) {
      expect(deliveryErrorKey(axiosError(400, code))).not.toBe(DELIVERY_FAILED_KEY);
    }
  });
});

describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('the copy exists in %s', (_locale, bundle) => {
  const driver = bundle.driver as Record<string, string>;

  it.each(['deliveryCodeInvalid', 'deliveryLocked', 'deliveryFailedBody'])('%s', key => {
    expect(driver[key]).toEqual(expect.any(String));
    expect(driver[key]).not.toBe('');
  });
});
