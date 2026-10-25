/**
 * What a refused review submit means, and the copy it is shown with.
 *
 * Shared by the two paths that post a review, so they read the same answer the
 * same way: ReviewModal (online) and the offline queue's replay
 * (services/offlineHandlers).
 *
 * The backend message is not shown: it is in the request's language, but its
 * wording belongs to the API, and a 5xx or a proxy page carries no usable
 * text. The codes the review endpoint refuses with are one list in
 * `@foodwaste/shared` (`REVIEW_CREATE_ERROR_CODES`, which the backend's
 * `review-create-error-codes.spec.ts` checks against its create path); each
 * has its answer below, in a `Record` over that list, so a code added there
 * does not compile here until it has one. `reviewErrors.test.ts` checks every
 * key in en / fr / ar.
 *
 * A leaf module (errorChain and shared constants only), so the queue can load
 * it without the review screen's UI.
 */

import { REVIEW_CREATE_ERROR_CODES, type ReviewCreateErrorCode } from '@foodwaste/shared';

import { apiErrorCodeOf, httpStatusOf } from '@/utils/errorChain';

/** Said when a submit finds the order already reviewed; the sheet closes. */
export const REVIEW_ALREADY_REVIEWED_KEY = 'reviews.errors.alreadyReviewed';

/** Anything else: an unknown code, a 5xx, no reply at all. */
export const REVIEW_GENERIC_ERROR_KEY = 'reviews.submitFailed';

/** A 429 from a proxy in front of the API carries no JSON code. */
const TOO_MANY_ATTEMPTS_KEY = 'reviews.errors.tooManyAttempts';

/**
 * The answer to each code `POST /reviews` refuses with: the copy that says
 * why (sending again will not help, so none of them is "please try again"),
 * "already reviewed", or the generic copy where that is the right advice.
 */
export const REVIEW_REFUSAL_KEYS: Readonly<Record<ReviewCreateErrorCode, string>> = Object.freeze({
  REVIEW_ORDER_NOT_COMPLETED: 'reviews.errors.orderNotCompleted',
  REVIEW_ORDER_NOT_YOURS: 'reviews.errors.orderNotYours',
  REVIEWER_INACTIVE: 'reviews.errors.reviewerInactive',
  REVIEW_OFFER_MISMATCH: 'reviews.errors.offerMismatch',
  REVIEW_ORDER_MISMATCH: 'reviews.errors.orderMismatch',
  REVIEW_OFFER_NOT_IN_ORDER: 'reviews.errors.offerNotInOrder',
  REVIEW_ORDER_REQUIRED: 'reviews.errors.orderRequired',
  REVIEW_OFFER_REQUIRED: 'reviews.errors.offerRequired',
  REVIEW_ESTABLISHMENT_INACTIVE: 'reviews.errors.establishmentInactive',
  REVIEW_OWN_ESTABLISHMENT: 'reviews.errors.ownEstablishment',
  ORDER_NOT_FOUND: 'reviews.errors.orderNotFound',
  OFFER_NOT_FOUND: 'reviews.errors.offerNotFound',
  ESTABLISHMENT_NOT_FOUND: 'reviews.errors.establishmentNotFound',
  RATE_LIMITED: TOO_MANY_ATTEMPTS_KEY,
  TOO_MANY_REQUESTS: TOO_MANY_ATTEMPTS_KEY,
  REVIEW_ALREADY_EXISTS: REVIEW_ALREADY_REVIEWED_KEY,
  // A 500: nothing the user did, so trying again is the advice.
  REVIEW_FAILED: REVIEW_GENERIC_ERROR_KEY,
  // A 500 after the save; a retry answers REVIEW_ALREADY_EXISTS and the sheet closes.
  REVIEWS_LOAD_FAILED: REVIEW_GENERIC_ERROR_KEY,
  // Unreachable: the JWT guard refuses a request with no user first.
  AUTH_REQUIRED: REVIEW_GENERIC_ERROR_KEY,
});

/** `[code, key]` for each refusal whose key `match` accepts, in the shared order. */
const refusalsAnswered = (match: (key: string) => boolean): [ReviewCreateErrorCode, string][] =>
  REVIEW_CREATE_ERROR_CODES.map((code): [ReviewCreateErrorCode, string] => [
    code,
    REVIEW_REFUSAL_KEYS[code],
  ]).filter(([, key]) => match(key));

/**
 * Codes meaning the user already has a live review for the order: from this
 * phone (a retry whose first reply was lost) or written elsewhere (another
 * device, or before a reinstall, since "reviewed" is a flag on this phone and
 * not the order's `isRated`). One review per order, so the order is reviewed.
 */
export const REVIEW_ALREADY_DONE_CODES: readonly string[] = Object.freeze(
  refusalsAnswered(key => key === REVIEW_ALREADY_REVIEWED_KEY).map(([code]) => code),
);

/**
 * The refusals with copy of their own. A Map, so a code named like an Object
 * property (`constructor`) finds nothing.
 */
export const REVIEW_ERROR_KEYS: ReadonlyMap<string, string> = new Map(
  refusalsAnswered(key => key !== REVIEW_ALREADY_REVIEWED_KEY && key !== REVIEW_GENERIC_ERROR_KEY),
);

/** True when the server answered that this order already has the user's review. */
export function isReviewAlreadyDone(error: unknown): boolean {
  const code = apiErrorCodeOf(error);
  return code !== undefined && REVIEW_ALREADY_DONE_CODES.includes(code);
}

/** Translation key for a refused submit that is not "already reviewed". */
export function reviewErrorKey(error: unknown): string {
  const code = apiErrorCodeOf(error);
  const byCode = code === undefined ? undefined : REVIEW_ERROR_KEYS.get(code);
  if (byCode !== undefined) return byCode;
  if (httpStatusOf(error) === 429) return TOO_MANY_ATTEMPTS_KEY;
  return REVIEW_GENERIC_ERROR_KEY;
}
