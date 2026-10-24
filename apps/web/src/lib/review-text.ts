/**
 * The sentence a reader sees for a review, decided without a translator.
 *
 * A review is stars plus highlight chips, nothing else: the consumer writes no
 * text and the merchant cannot reply (.claude/work/structured-reviews.md). So
 * the sentence is written from the rating and the highlight tags in the
 * VIEWER's language, the same way the mobile app does
 * (`apps/mobile/src/features/offers/utils/reviewComment.ts`).
 *
 * This module decides WHAT to say; `useReviewText` turns it into words with
 * next-intl. Kept apart so the rule is a pure function and the translator stays
 * where the key scanner can see its namespace.
 */

import { REVIEW_HIGHLIGHT_TAGS, type ReviewHighlightTag } from '@foodwaste/shared';

/**
 * The tags a review stores, one per highlight chip: the closed set from
 * `@foodwaste/shared`, the one the backend (`highlightsOf`, its trending
 * aggregation) and the mobile app (`highlightsFromTags`) read too.
 */
export type ReviewTag = ReviewHighlightTag;

/**
 * The highlight a tag names, or null for anything outside the closed set (an
 * old free-text keyword, a detailed-rating key such as `foodQuality`, a typo,
 * "toString"). Never shown raw. Read exactly as the backend and the app read
 * tags, so one stored review reads the same in every client.
 */
export function toReviewTag(key: string): ReviewTag | null {
  return (REVIEW_HIGHLIGHT_TAGS as readonly string[]).includes(key) ? (key as ReviewTag) : null;
}

/** The known highlights among `tags`, in the order given, once each. */
export function reviewTagsOf(tags: readonly string[] | null | undefined): ReviewTag[] {
  const out: ReviewTag[] = [];
  for (const raw of tags ?? []) {
    const tag = toReviewTag(raw);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export type ReviewTone = 'great' | 'okay' | 'poor';

/** 4-5 great, 3 okay, below 3 poor. A fractional 3.5 is okay, not poor. */
export function reviewTone(rating: number): ReviewTone {
  if (rating >= 4) return 'great';
  if (rating >= 3) return 'okay';
  return 'poor';
}

/** The fields of a review the sentence is written from. */
export interface ReviewTextSource {
  overallRating: number;
  tags?: readonly string[] | null | undefined;
  comment?: string | null | undefined;
}

export type ReviewSentence =
  { kind: 'stored'; text: string } | { kind: 'written'; tone: ReviewTone; highlights: ReviewTag[] };

/**
 * - No recognised highlight tag and a stored comment: the stored comment, as
 *   written (a review from before structured reviews).
 * - Otherwise: written from rating + highlights; no highlights gives the plain
 *   sentence for the rating's tone.
 *
 * A stored comment next to highlight tags is ignored: the app composed those
 * from the same answers in the reviewer's language, so the viewer's
 * own-language sentence says the same thing.
 */
export function describeReviewText(review: ReviewTextSource): ReviewSentence {
  const highlights = reviewTagsOf(review.tags);
  const stored = review.comment?.trim() ?? '';
  if (highlights.length === 0 && stored.length > 0) return { kind: 'stored', text: stored };
  return { kind: 'written', tone: reviewTone(review.overallRating), highlights };
}

/** A count per highlight, as the trending widget shows it. */
export interface HighlightCount {
  tag: ReviewTag;
  count: number;
}

/**
 * Trending keywords reduced to known highlights. Unknown keywords are dropped
 * rather than shown untranslated; a highlight named twice keeps its first,
 * highest-ranked entry.
 */
export function highlightCounts(
  keywords: ReadonlyArray<{ keyword: string; count: number }>,
): HighlightCount[] {
  const out: HighlightCount[] = [];
  for (const { keyword, count } of keywords) {
    const tag = toReviewTag(keyword);
    if (tag && !out.some(entry => entry.tag === tag)) out.push({ tag, count });
  }
  return out;
}
