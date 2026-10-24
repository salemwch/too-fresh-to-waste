/**
 * What a refused review submit means, and the copy it is shown with.
 *
 * Shared by the two paths that post a review, so they read the same answer the
 * same way: ReviewModal (online) and the offline queue's replay
 * (services/offlineHandlers).
 *
 * The backend message is not shown: it is in the request's language, but its
 * wording belongs to the API, and a 5xx or a proxy page carries no usable
 * text. Each code the review endpoint refuses with has its own key, in en / fr
 * / ar, unless it is listed as deliberately generic in `reviewErrors.test.ts`,
 * which reads the codes from the backend's create path and checks both.
 *
 * A leaf module (errorChain only), so the queue can load it without the
 * review screen's UI.
 */

import { apiErrorCodeOf, httpStatusOf } from '@/utils/errorChain';

/**
 * Codes meaning the user already has a live review for the order: from this
 * phone (a retry whose first reply was lost) or written elsewhere (another
 * device, or before a reinstall, since "reviewed" is a flag on this phone and
 * not the order's `isRated`). One review per order, so the order is reviewed.
 */
export const REVIEW_ALREADY_DONE_CODES: readonly string[] = Object.freeze([
  'REVIEW_ALREADY_EXISTS',
]);

/** Said when a submit finds the order already reviewed; the sheet closes. */
export const REVIEW_ALREADY_REVIEWED_KEY = 'reviews.errors.alreadyReviewed';

/**
 * The refusals `POST /reviews` sends (ReviewsService.create, and its rate
 * limit), each with the copy that says why. Sending again will not help, so
 * none of them is the generic "please try again". A Map, so a code named like
 * an Object property (`constructor`) finds nothing.
 */
export const REVIEW_ERROR_KEYS: ReadonlyMap<string, string> = new Map([
  ['REVIEW_ORDER_NOT_COMPLETED', 'reviews.errors.orderNotCompleted'],
  ['REVIEW_ORDER_NOT_YOURS', 'reviews.errors.orderNotYours'],
  ['REVIEWER_INACTIVE', 'reviews.errors.reviewerInactive'],
  ['REVIEW_OFFER_MISMATCH', 'reviews.errors.offerMismatch'],
  ['REVIEW_ORDER_MISMATCH', 'reviews.errors.orderMismatch'],
  ['REVIEW_OFFER_NOT_IN_ORDER', 'reviews.errors.offerNotInOrder'],
  ['REVIEW_ORDER_REQUIRED', 'reviews.errors.orderRequired'],
  ['REVIEW_OFFER_REQUIRED', 'reviews.errors.offerRequired'],
  ['REVIEW_ESTABLISHMENT_INACTIVE', 'reviews.errors.establishmentInactive'],
  ['REVIEW_OWN_ESTABLISHMENT', 'reviews.errors.ownEstablishment'],
  ['ORDER_NOT_FOUND', 'reviews.errors.orderNotFound'],
  ['OFFER_NOT_FOUND', 'reviews.errors.offerNotFound'],
  ['ESTABLISHMENT_NOT_FOUND', 'reviews.errors.establishmentNotFound'],
  ['RATE_LIMITED', 'reviews.errors.tooManyAttempts'],
  ['TOO_MANY_REQUESTS', 'reviews.errors.tooManyAttempts'],
]);

/** A 429 from a proxy in front of the API carries no JSON code. */
const TOO_MANY_ATTEMPTS_KEY = 'reviews.errors.tooManyAttempts';

/** Anything else: an unknown code, a 5xx, no reply at all. */
export const REVIEW_GENERIC_ERROR_KEY = 'reviews.submitFailed';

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
