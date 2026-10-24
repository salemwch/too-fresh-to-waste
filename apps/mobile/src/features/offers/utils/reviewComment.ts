/**
 * The sentence a reader sees for a review.
 *
 * A review is stars plus highlight chips, nothing else: the consumer writes no
 * text (.claude/work/structured-reviews.md). So the sentence is written here,
 * from the rating and the highlights, in the VIEWER's language - a French
 * reader sees French whatever language the reviewer used.
 *
 * Reviews stored before that change keep their `comment` (expand/contract). One
 * with a stored comment and no highlight tags shows that comment as written;
 * every other review is written from rating + tags. See `reviewDisplayText`.
 *
 * The sentence follows the rating: it once said "Really enjoyed this surprise
 * bag" whenever a highlight was ticked, including on a one-star review. The
 * highlights are listed as what the reviewer liked.
 */

import type { Translate } from '@/i18n/translate';
import type { ReviewHighlightTag } from '@foodwaste/shared';

/** Detailed-rating keys, in the order the chips show. */
export const REVIEW_HIGHLIGHT_KEYS = [
  'foodQuality',
  'valueForMoney',
  'serviceQuality',
  'packaging',
  'pickupExperience',
  'sustainability',
] as const;

export type ReviewHighlightKey = (typeof REVIEW_HIGHLIGHT_KEYS)[number];

/** Literal keys, so a grep for any of them finds its call site. */
export const HIGHLIGHT_LABEL_KEYS: Readonly<Record<ReviewHighlightKey, string>> = Object.freeze({
  foodQuality: 'reviews.highlights.foodQuality',
  valueForMoney: 'reviews.highlights.valueForMoney',
  serviceQuality: 'reviews.highlights.serviceQuality',
  packaging: 'reviews.highlights.packaging',
  pickupExperience: 'reviews.highlights.pickupExperience',
  sustainability: 'reviews.highlights.sustainability',
});

export const isReviewHighlightKey = (key: string): key is ReviewHighlightKey =>
  Object.prototype.hasOwnProperty.call(HIGHLIGHT_LABEL_KEYS, key);

/**
 * The tags a review stores, one per highlight chip: the closed set from
 * @foodwaste/shared (REVIEW_HIGHLIGHT_TAGS), which the backend and the web read
 * too. A tag added there does not compile here until it has a highlight below.
 */
export type ReviewTag = ReviewHighlightTag;

/** Each tag (what ReviewModal sends) mapped to its highlight key. */
export const REVIEW_TAG_HIGHLIGHTS: Readonly<Record<ReviewTag, ReviewHighlightKey>> = Object.freeze(
  {
    food: 'foodQuality',
    value: 'valueForMoney',
    staff: 'serviceQuality',
    packaged: 'packaging',
    pickup: 'pickupExperience',
    eco: 'sustainability',
  },
);

const isReviewTag = (tag: string): tag is ReviewTag =>
  Object.prototype.hasOwnProperty.call(REVIEW_TAG_HIGHLIGHTS, tag);

/**
 * The highlights a review's tags name, in the order given, once each. A tag
 * outside the closed set (an old or foreign value) is ignored rather than shown
 * raw. Own-property lookup, so "toString" is not a tag.
 */
export function highlightsFromTags(
  tags: readonly string[] | null | undefined,
): ReviewHighlightKey[] {
  const out: ReviewHighlightKey[] = [];
  for (const tag of tags ?? []) {
    if (!isReviewTag(tag)) continue;
    const key = REVIEW_TAG_HIGHLIGHTS[tag];
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** "a", "a and b", "a, b and c" - separators come from the locale. */
export function joinHighlights(labels: readonly string[], t: Translate): string {
  if (labels.length <= 1) return labels[0] ?? '';
  const head = labels.slice(0, -1).join(t('reviews.listSeparator', {}));
  const last = labels[labels.length - 1] ?? '';
  return t('reviews.listAnd', { head, last });
}

type Tone = 'great' | 'okay' | 'poor';

/** 4-5 great, 3 okay, below 3 poor. A fractional 3.5 is okay, not poor. */
const toneFor = (rating: number): Tone => {
  if (rating >= 4) return 'great';
  if (rating >= 3) return 'okay';
  return 'poor';
};

const PLAIN_KEYS: Readonly<Record<Tone, string>> = Object.freeze({
  great: 'reviews.commentGreat',
  okay: 'reviews.commentOkay',
  poor: 'reviews.commentPoor',
});

const WITH_HIGHLIGHTS_KEYS: Readonly<Record<Tone, string>> = Object.freeze({
  great: 'reviews.commentGreatWith',
  okay: 'reviews.commentOkayWith',
  poor: 'reviews.commentPoorWith',
});

export function buildReviewComment(
  rating: number,
  highlights: readonly ReviewHighlightKey[],
  t: Translate,
): string {
  const tone = toneFor(rating);
  if (highlights.length === 0) return t(PLAIN_KEYS[tone], {});

  const labels = highlights.map(key => t(HIGHLIGHT_LABEL_KEYS[key], {}));
  return t(WITH_HIGHLIGHTS_KEYS[tone], { highlights: joinHighlights(labels, t) });
}

/** The fields of a review the sentence is written from. */
export interface ReviewTextSource {
  overallRating: number;
  tags?: readonly string[] | null;
  comment?: string | null;
}

/**
 * The text to show for a review, in the viewer's language (`t`).
 *
 * - No recognised highlight tag and a stored comment: the stored comment, as
 *   written (a review from before structured reviews).
 * - Otherwise: written from rating + highlights. No highlights gives the plain
 *   sentence for the rating's tone.
 *
 * A stored comment next to highlight tags is ignored: those comments were
 * composed by the app from the same answers, in the reviewer's language, so the
 * viewer's own-language sentence says the same thing.
 */
export function reviewDisplayText(review: ReviewTextSource, t: Translate): string {
  const highlights = highlightsFromTags(review.tags);
  const stored = review.comment?.trim() ?? '';
  if (highlights.length === 0 && stored.length > 0) return stored;
  return buildReviewComment(review.overallRating, highlights, t);
}
