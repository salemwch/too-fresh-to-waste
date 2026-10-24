/**
 * Points for reviewing an order: once per reviewed order, whatever the review
 * says (owner, 2026-10-24: a review is stars plus highlights, no text, so no
 * word count). Paid by `GamificationService.awardReviewPoints`, and by the
 * 20261024-01 migration for the reviews written while it never paid.
 */
export const REVIEW_POINTS = 10;
