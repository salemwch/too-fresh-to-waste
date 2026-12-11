import type { ServiceError } from '@/utils/serviceError';

/**
 * The backend's refusal when no gift of the customer waits any more: an
 * earlier choice (on another screen or phone) or the 24 h sequence rule gave
 * them their goal first. The choice is final, so nothing was changed.
 */
const NOTHING_PENDING_CODE = 'DONATION_NOTHING_PENDING';

const ALREADY_GIVEN_KEY = 'donations.choice.errorAlreadyGiven';
const NETWORK_ERROR_KEY = 'donations.choice.errorNetwork';
const GENERIC_ERROR_KEY = 'donations.choice.errorGeneric';

/** True when the server said the gifts already have their goal. */
export function isAlreadyGiven(error: ServiceError | null | undefined): boolean {
  if (error === null || error === undefined) return false;
  return error.code === NOTHING_PENDING_CODE || error.httpStatus === 409;
}

/**
 * Translation key for a failed choice: already given (409), no connection
 * (the choice stays selected, to send again), or anything else.
 */
export function goalChoiceErrorKey(error: ServiceError): string {
  if (isAlreadyGiven(error)) return ALREADY_GIVEN_KEY;
  if (error.isNetworkFailure === true) return NETWORK_ERROR_KEY;
  return GENERIC_ERROR_KEY;
}
