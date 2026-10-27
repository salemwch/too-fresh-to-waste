/*
 * Plain values only: no zod, nothing that runs a schema builder on import. A
 * client that needs one of these lists must not download the validation
 * library with it - the web reviews pages carried all of zod (~122 KB) for two
 * arrays while they lived in `review.schemas.ts` (2026-10-27).
 */

/**
 * The highlights a consumer can pick. A review is stars plus these chips: no
 * free text, no merchant reply (owner decision, 2026-10-24). The backend's
 * `REVIEW_HIGHLIGHTS` is this constant, and the mobile `HIGHLIGHT_OPTIONS` is
 * built from it.
 */
export const REVIEW_HIGHLIGHT_TAGS = [
  'food',
  'value',
  'staff',
  'packaged',
  'pickup',
  'eco',
] as const;

export type ReviewHighlightTag = (typeof REVIEW_HIGHLIGHT_TAGS)[number];

/** Why a review can be reported. */
export const REPORT_REASONS = [
  'spam',
  'inappropriate',
  'fake',
  'offensive',
  'irrelevant',
  'other',
] as const;

/**
 * Every error code `POST /reviews` answers with: `ReviewsController.create`,
 * `ReviewsService.create` and the methods it calls, and the route's rate
 * limit (`RATE_LIMITED` from its `RateLimitGuard`; `TOO_MANY_REQUESTS`, the
 * global filter's code for any other 429 without a code of its own).
 *
 * One list, read by both sides. The backend's
 * `review-create-error-codes.spec.ts` scans the create path and fails on a
 * code thrown there and missing here, or listed here and no longer thrown,
 * and `shared-error-codes.spec.ts` fails until each is in the en / fr / ar
 * catalogs. Clients map each one through a `Record<ReviewCreateErrorCode, ...>`,
 * so a code added here does not compile until it has its copy.
 */
export const REVIEW_CREATE_ERROR_CODES = Object.freeze([
  'AUTH_REQUIRED',
  'REVIEW_ORDER_REQUIRED',
  'REVIEW_OFFER_REQUIRED',
  'REVIEWER_INACTIVE',
  'ESTABLISHMENT_NOT_FOUND',
  'REVIEW_ESTABLISHMENT_INACTIVE',
  'REVIEW_OWN_ESTABLISHMENT',
  'REVIEW_ALREADY_EXISTS',
  'ORDER_NOT_FOUND',
  'REVIEW_ORDER_NOT_YOURS',
  'REVIEW_ORDER_MISMATCH',
  'REVIEW_ORDER_NOT_COMPLETED',
  'REVIEW_OFFER_NOT_IN_ORDER',
  'OFFER_NOT_FOUND',
  'REVIEW_OFFER_MISMATCH',
  'REVIEW_FAILED',
  'RATE_LIMITED',
  'TOO_MANY_REQUESTS',
] as const);

export type ReviewCreateErrorCode = (typeof REVIEW_CREATE_ERROR_CODES)[number];

/** The codes in that list sent by the route's rate limits, not by the create path. */
export const REVIEW_CREATE_RATE_LIMIT_CODES: readonly ReviewCreateErrorCode[] = Object.freeze([
  'RATE_LIMITED',
  'TOO_MANY_REQUESTS',
]);
