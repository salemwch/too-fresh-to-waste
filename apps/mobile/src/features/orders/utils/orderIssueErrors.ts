/**
 * Backend error codes for cancelling an order and reporting a problem, and the
 * translation key each one renders as.
 *
 * The codes are declared once, in `@foodwaste/shared`. The maps below are typed
 * `Record<code, ...>`, so a code added there does not compile here until it
 * has copy; the backend's `shared-error-codes.spec.ts` checks the same lists
 * against its en / fr / ar catalogs; `orderIssueErrors.test.ts` checks every
 * key below against all three app locales
 * (.claude/rules/registration-chains.md).
 *
 * The backend message is never shown: it is in the request's language, but its
 * wording belongs to the API, and a 5xx or a proxy page carries no usable text.
 */

import {
  apiErrorCode,
  ORDER_CANCEL_ERROR_CODES,
  ORDER_ISSUE_API_ERROR_CODES,
  ORDER_ISSUE_ERROR_CODES,
  ORDER_NOT_CANCELLABLE_CODES,
  type OrderCancelErrorCode,
  type OrderIssueApiErrorCode,
  type OrderIssueErrorCode,
} from '@foodwaste/shared';

/** Flat keys under `orderIssue.errors`, one per backend code. */
export const ORDER_ISSUE_ERROR_KEYS: Readonly<Record<OrderIssueErrorCode, string>> = Object.freeze({
  ORDER_ISSUE_NOT_ELIGIBLE: 'orderIssue.errors.ORDER_ISSUE_NOT_ELIGIBLE',
  ORDER_ISSUE_WINDOW_CLOSED: 'orderIssue.errors.ORDER_ISSUE_WINDOW_CLOSED',
  ORDER_ISSUE_ALREADY_REPORTED: 'orderIssue.errors.ORDER_ISSUE_ALREADY_REPORTED',
  ORDER_ISSUE_PHOTO_REQUIRED: 'orderIssue.errors.ORDER_ISSUE_PHOTO_REQUIRED',
  ORDER_ISSUE_PHOTO_INVALID: 'orderIssue.errors.ORDER_ISSUE_PHOTO_INVALID',
  ORDER_ISSUE_DESCRIPTION_REQUIRED: 'orderIssue.errors.ORDER_ISSUE_DESCRIPTION_REQUIRED',
});

interface ApiRefusalCopy {
  /** The HTTP status that means the same without a code, if any. */
  status: number | null;
  key: string;
}

/**
 * API-wide codes a report can also be refused with, outside the report's own
 * list (`ORDER_ISSUE_API_ERROR_CODES`). The HTTP status backs the code up: a
 * 413 or 429 from a proxy in front of the API carries no JSON code at all.
 *
 * ACCESS_DENIED and ORDER_NOT_FOUND are left to the generic copy on purpose:
 * this screen loads the order through the same ownership and existence checks
 * first (and shows its own load error when they fail), so the report POST only
 * meets them if the order vanished in between.
 */
const ORDER_ISSUE_API_COPY: Readonly<Record<OrderIssueApiErrorCode, ApiRefusalCopy>> =
  Object.freeze({
    // Multer's limit. Reachable when the picker reports no fileSize, so the
    // phone could not check the size before sending.
    PAYLOAD_TOO_LARGE: { status: 413, key: 'orderIssue.errors.photoTooLarge' },
    // The report route's throttle: 5 per 10 minutes per user.
    TOO_MANY_REQUESTS: { status: 429, key: 'orderIssue.errors.tooManyAttempts' },
    // Storage refused the photo; nothing was saved, so sending again is safe.
    FILE_UPLOAD_FAILED: { status: null, key: 'orderIssue.errors.uploadFailed' },
  });

/** The same, as a list in the shared order (a code is matched before a status). */
export const ORDER_ISSUE_API_ERRORS: ReadonlyArray<
  ApiRefusalCopy & { code: OrderIssueApiErrorCode }
> = Object.freeze(
  ORDER_ISSUE_API_ERROR_CODES.map(code => ({ code, ...ORDER_ISSUE_API_COPY[code] })),
);

/** The request never reached the server, or its answer never came back. */
export const ORDER_ISSUE_NETWORK_ERROR_KEY = 'orderIssue.errors.network';

/** Anything else: a 5xx, an unknown code, a proxy page. */
export const ORDER_ISSUE_GENERIC_ERROR_KEY = 'orderIssue.errors.generic';

/** Flat keys: the `orders` namespace holds strings only. */
export const CANCEL_ERROR_KEYS: Readonly<Record<OrderCancelErrorCode, string>> = Object.freeze({
  CANCEL_WINDOW_CLOSED: 'orders.cancelErrorWindowClosed',
});

export const CANCEL_ERROR_NOT_CANCELLABLE_KEY = 'orders.cancelErrorNotCancellable';

/** Timeout or no connection: the cancel may or may not have reached us. */
export const CANCEL_ERROR_NETWORK_KEY = 'orders.cancelErrorNetwork';

export const CANCEL_ERROR_GENERIC_KEY = 'orders.cancelErrorGeneric';

/**
 * Axios's codes for a request that got no answer: a timeout (`ECONNABORTED`
 * from the XHR adapter, `ETIMEDOUT` with `transitional.clarifyTimeoutError`)
 * or no connection (`ERR_NETWORK`). A cancelled request (`ERR_CANCELED`) is
 * not a failure and is not listed.
 */
const TRANSPORT_CODES: readonly string[] = Object.freeze([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ERR_NETWORK',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * The code of a failed request. `ordersService` rethrows an Error carrying the
 * backend's `code`; anything else is read the shared way.
 */
function readErrorCode(error: unknown): string | undefined {
  if (isRecord(error)) {
    const { code } = error;
    if (typeof code === 'string' && code !== '') return code;
  }
  return apiErrorCode(error);
}

/** The HTTP status `ordersService` keeps on the errors it rethrows, if any. */
function readHttpStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined;
  const status = error['httpStatus'];
  return typeof status === 'number' ? status : undefined;
}

const isOneOf = <T extends string>(set: readonly T[], value: string | undefined): value is T =>
  value !== undefined && (set as readonly string[]).includes(value);

/**
 * True when the request failed in transit (timeout, no connection) rather than
 * being refused: sending again can work, so the screen offers a retry and says
 * to check the connection. `ordersService` marks these `isNetworkFailure`.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (!isRecord(error)) return false;
  if (error['isNetworkFailure'] === true) return true;
  return isOneOf(TRANSPORT_CODES, readErrorCode(error));
}

/** The report error's code when the backend sent a known one, else null. */
export function orderIssueErrorCode(error: unknown): OrderIssueErrorCode | null {
  const code = readErrorCode(error);
  return isOneOf(ORDER_ISSUE_ERROR_CODES, code) ? code : null;
}

/**
 * Translation key for a failed report: the report's own copy, then the
 * API-wide refusals (by code, else by HTTP status), then network, then generic.
 */
export function orderIssueErrorKey(error: unknown): string {
  const code = orderIssueErrorCode(error);
  if (code !== null) return ORDER_ISSUE_ERROR_KEYS[code];
  const raw = readErrorCode(error);
  const status = readHttpStatus(error);
  const api =
    ORDER_ISSUE_API_ERRORS.find(entry => entry.code === raw) ??
    ORDER_ISSUE_API_ERRORS.find(entry => entry.status !== null && entry.status === status);
  if (api !== undefined) return api.key;
  return isNetworkFailure(error) ? ORDER_ISSUE_NETWORK_ERROR_KEY : ORDER_ISSUE_GENERIC_ERROR_KEY;
}

/** The cancel error's code when the backend sent a known one, else null. */
export function cancelErrorCode(error: unknown): OrderCancelErrorCode | null {
  const code = readErrorCode(error);
  return isOneOf(ORDER_CANCEL_ERROR_CODES, code) ? code : null;
}

/**
 * True when the server refused the cancel because the order is past it
 * (`ORDER_NOT_CANCELLABLE_CODES`): already past the states a cancel can stop,
 * out with a driver, a cash order inside its last hour, or a cancel that lost
 * the race to a status change (one of the first two, or a 409).
 */
function isNotCancellable(error: unknown): boolean {
  return (
    isOneOf(ORDER_NOT_CANCELLABLE_CODES, readErrorCode(error)) || readHttpStatus(error) === 409
  );
}

/**
 * True when the server answered that this order cannot be cancelled (window
 * closed, or past a cancellable status). The button is then hidden for this
 * order data even if the phone's clock still says the window is open.
 */
export function isCancelRefusal(error: unknown): boolean {
  return cancelErrorCode(error) !== null || isNotCancellable(error);
}

/**
 * Translation key for a failed cancel. "Check your connection" only for a real
 * transport failure; a refusal says the order can no longer be cancelled.
 */
export function cancelErrorKey(error: unknown): string {
  const code = cancelErrorCode(error);
  if (code !== null) return CANCEL_ERROR_KEYS[code];
  if (isNotCancellable(error)) return CANCEL_ERROR_NOT_CANCELLABLE_KEY;
  return isNetworkFailure(error) ? CANCEL_ERROR_NETWORK_KEY : CANCEL_ERROR_GENERIC_KEY;
}
