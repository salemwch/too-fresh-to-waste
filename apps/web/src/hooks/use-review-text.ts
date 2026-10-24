'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import {
  describeReviewText,
  type ReviewTag,
  type ReviewTextSource,
  type ReviewTone,
} from '@/lib/review-text';

/** Literal keys, so the key scanner checks every one in en, fr and ar. */
const PLAIN_KEYS = {
  great: 'commentGreat',
  okay: 'commentOkay',
  poor: 'commentPoor',
} as const satisfies Record<ReviewTone, string>;

const WITH_HIGHLIGHTS_KEYS = {
  great: 'commentGreatWith',
  okay: 'commentOkayWith',
  poor: 'commentPoorWith',
} as const satisfies Record<ReviewTone, string>;

const HIGHLIGHT_KEYS = {
  food: 'highlights.food',
  value: 'highlights.value',
  staff: 'highlights.staff',
  packaged: 'highlights.packaged',
  pickup: 'highlights.pickup',
  eco: 'highlights.eco',
} as const satisfies Record<ReviewTag, string>;

export interface ReviewTextFormatter {
  /** The review's sentence in the viewer's language (see `describeReviewText`). */
  text: (review: ReviewTextSource) => string;
  /** A highlight's translated label. */
  highlightLabel: (tag: ReviewTag) => string;
}

/**
 * Writes a review's sentence in the viewer's locale. Mirrors the mobile
 * `reviewDisplayText`: same templates, same list joining ("a, b and c" with the
 * locale's separator and conjunction). Stable identity per locale.
 */
export function useReviewText(): ReviewTextFormatter {
  const t = useTranslations('dashboard.reviewText');

  return useMemo<ReviewTextFormatter>(() => {
    const highlightLabel = (tag: ReviewTag): string => t(HIGHLIGHT_KEYS[tag]);

    const join = (labels: readonly string[]): string => {
      if (labels.length <= 1) return labels[0] ?? '';
      const head = labels.slice(0, -1).join(t('listSeparator'));
      const last = labels[labels.length - 1] ?? '';
      return t('listAnd', { head, last });
    };

    const text = (review: ReviewTextSource): string => {
      const sentence = describeReviewText(review);
      if (sentence.kind === 'stored') return sentence.text;
      if (sentence.highlights.length === 0) return t(PLAIN_KEYS[sentence.tone]);
      return t(WITH_HIGHLIGHTS_KEYS[sentence.tone], {
        highlights: join(sentence.highlights.map(highlightLabel)),
      });
    };

    return { text, highlightLabel };
  }, [t]);
}
