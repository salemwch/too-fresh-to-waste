/**
 * Why `POST /drivers/orders/:id/deliver` refused the customer's code, as the
 * copy shown under the code field.
 *
 * The codes are declared once, in `@foodwaste/shared`
 * (`DELIVERY_CODE_ERROR_CODES`); the map below is typed over that list, so a
 * code added there does not compile here until it has copy. The backend
 * message is never shown: its wording belongs to the API.
 */

import {
  apiErrorCode,
  DELIVERY_CODE_ERROR_CODES,
  type DeliveryCodeErrorCode,
} from '@foodwaste/shared';

const DELIVERY_CODE_ERROR_KEYS: Readonly<Record<DeliveryCodeErrorCode, string>> = Object.freeze({
  // 400: a wrong code; one attempt counted.
  DELIVERY_CODE_INVALID: 'driver.deliveryCodeInvalid',
  // 403: five wrong codes locked the order; support unlocks it.
  DELIVERY_LOCKED: 'driver.deliveryLocked',
});

/** Anything else: no connection, a 5xx, the order changed meanwhile. */
export const DELIVERY_FAILED_KEY = 'driver.deliveryFailedBody';

const isDeliveryCodeError = (code: string | undefined): code is DeliveryCodeErrorCode =>
  code !== undefined && (DELIVERY_CODE_ERROR_CODES as readonly string[]).includes(code);

/** The code was wrong: the order is as the screen knows it, one attempt spent. */
export const isWrongDeliveryCode = (error: unknown): boolean =>
  apiErrorCode(error) === 'DELIVERY_CODE_INVALID';

/** The order is locked: this attempt locked it, or an earlier one did. */
export const isDeliveryLockedError = (error: unknown): boolean =>
  apiErrorCode(error) === 'DELIVERY_LOCKED';

/** Translation key for a refused delivery: the code's own copy, else the generic failure. */
export function deliveryErrorKey(error: unknown): string {
  const code = apiErrorCode(error);
  return isDeliveryCodeError(code) ? DELIVERY_CODE_ERROR_KEYS[code] : DELIVERY_FAILED_KEY;
}
