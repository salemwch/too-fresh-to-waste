/**
 * The rules for a delivery that failed after pickup: the reasons the backend
 * accepts and the outcomes each may end with. The app sends nothing the
 * backend rejects (`DriverCashService.onFailed`).
 */

import { allowedRecoveries, defaultRecovery, FAILURE_REASONS } from '../deliveryCash';

describe('failure recovery rules', () => {
  it('offers every reason the backend accepts', () => {
    expect([...FAILURE_REASONS].sort()).toEqual(
      [
        'CUSTOMER_REFUSED',
        'CUSTOMER_UNAVAILABLE',
        'CUSTOMER_UNREACHABLE',
        'DRIVER_FAULT',
        'MERCHANT_FAULT',
      ].sort(),
    );
  });

  it('only lets a merchant-fault failure end with the food back at the merchant', () => {
    expect(allowedRecoveries('MERCHANT_FAULT')).toEqual(['RETURNED_TO_MERCHANT']);
    expect(defaultRecovery('MERCHANT_FAULT')).toBe('RETURNED_TO_MERCHANT');
  });

  it.each([
    'CUSTOMER_REFUSED',
    'CUSTOMER_UNREACHABLE',
    'CUSTOMER_UNAVAILABLE',
    'DRIVER_FAULT',
  ] as const)('lets %s choose any outcome, defaulting to "not decided yet"', reason => {
    expect(allowedRecoveries(reason)).toEqual([
      'RECOVERABLE_PENDING',
      'RETURNED_TO_MERCHANT',
      'UNRECOVERABLE',
    ]);
    // The safe default: no loss booked until someone decides.
    expect(defaultRecovery(reason)).toBe('RECOVERABLE_PENDING');
  });
});
