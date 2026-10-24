import { REVIEW_HIGHLIGHT_TAGS, type ReviewHighlightTag } from '@foodwaste/shared';

/**
 * A review is stars plus highlight chips (owner decision, 2026-10-24): the
 * consumer writes no text. The chips are a closed set, stored as the review's
 * `tags`.
 *
 * Everything else a review used to carry from the client is now derived here
 * from the rating and the highlights, so no client can claim a value the
 * product never asked for.
 */

/**
 * The highlight keys, in the order the review sheet shows them: the shared
 * `REVIEW_HIGHLIGHT_TAGS`, which the mobile sheet and the web page read too.
 * Not a copy, so the API cannot refuse a chip the apps offer
 * (`review-highlights-shared.spec.ts`).
 */
export const REVIEW_HIGHLIGHTS: readonly ReviewHighlightTag[] = REVIEW_HIGHLIGHT_TAGS;

export type ReviewHighlight = ReviewHighlightTag;

/** The `detailedRatings` key each highlight scores, as the app always mapped it. */
const HIGHLIGHT_DETAILED_RATING = Object.freeze({
  food: 'foodQuality',
  value: 'valueForMoney',
  staff: 'serviceQuality',
  packaged: 'packaging',
  pickup: 'pickupExperience',
  eco: 'sustainability',
} as const satisfies Record<ReviewHighlight, string>);

export type DetailedRatingKey = (typeof HIGHLIGHT_DETAILED_RATING)[ReviewHighlight];

/** A rating at or above this is a recommendation, as the app has always sent it. */
const RECOMMENDED_FROM_RATING = 4;

const isReviewHighlight = (value: unknown): value is ReviewHighlight =>
  typeof value === 'string' && (REVIEW_HIGHLIGHTS as readonly string[]).includes(value);

/**
 * The highlights among stored tags, each once, in the order they were picked.
 * A review stored before the closed set may carry other tags; they are not
 * highlights and are left out.
 */
export function highlightsOf(tags: readonly unknown[] | null | undefined): ReviewHighlight[] {
  const seen = new Set<ReviewHighlight>();
  for (const tag of tags ?? []) {
    if (isReviewHighlight(tag)) {
      seen.add(tag);
    }
  }
  return [...seen];
}

/**
 * Each picked highlight scores the overall rating, as the app has always
 * derived it. None picked: no detailed ratings at all.
 */
export function detailedRatingsFor(
  rating: number,
  highlights: readonly ReviewHighlight[],
): Partial<Record<DetailedRatingKey, number>> {
  const ratings: Partial<Record<DetailedRatingKey, number>> = {};
  for (const highlight of highlights) {
    ratings[HIGHLIGHT_DETAILED_RATING[highlight]] = rating;
  }
  return ratings;
}

export const isRecommendedFor = (rating: number): boolean => rating >= RECOMMENDED_FROM_RATING;
