import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';

import { ReviewsPage } from '../reviews-page';

import type { Review, TrendingKeyword } from '@/types/reviews';

/**
 * The merchant reviews page's review cards and trending-highlights panel,
 * rendered. Both are private to reviews-page.tsx, so they are reached through
 * the page with its data hooks mocked.
 *
 * A card shows the sentence written from rating + highlights in the viewer's
 * language; a review from before structured reviews (stored comment, no known
 * highlight) shows its comment; a stored comment never beats highlights
 * (lib/review-text.ts `describeReviewText`). The panel shows only the six
 * known highlights, and nothing at all when none is trending.
 */

let reviews: Review[] = [];
let keywords: TrendingKeyword[] = [];

jest.mock('@/hooks/use-merchant-reviews', () => ({
  useReviewAnalytics: () => ({ data: undefined, isLoading: false }),
  useMerchantReviews: () => ({
    data: { reviews, meta: { totalPages: 1 } },
    isLoading: false,
    isError: false,
  }),
  useTrendingKeywords: () => ({ data: keywords, isLoading: false }),
  useReportReview: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishments: () => ({ data: [] }),
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const MESSAGES = { en, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  reviews = [];
  keywords = [];
});
afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

/**
 * A review with only the fields the card reads set. The shared `Review` type
 * carries moderation, metrics and images the card never touches, so the
 * fixture is cast rather than filled with values no assertion reads.
 */
const review = (fields: Partial<Review> & Pick<Review, 'id' | 'overallRating'>): Review =>
  ({
    createdAt: '2026-10-20T10:00:00.000Z',
    isVerifiedPurchase: true,
    ...fields,
  }) as Review;

const renderPage = (locale: Locale = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <ReviewsPage />
    </NextIntlClientProvider>,
  );

/** The sentence paragraphs, one per card, in list order. */
const sentences = (): string[] =>
  Array.from(document.querySelectorAll('p.leading-relaxed')).map(p => p.textContent ?? '');

describe('ReviewCard', () => {
  it('writes a structured review (stars + highlights, no comment) in English', () => {
    reviews = [review({ id: 'r1', overallRating: 5, tags: ['food', 'value', 'staff'] })];

    renderPage('en');

    expect(sentences()).toEqual([
      'Delicious food, Great value and Friendly staff! Really enjoyed this surprise bag.',
    ]);
  });

  it('writes the same review in Arabic, with the Arabic list joining', () => {
    reviews = [review({ id: 'r1', overallRating: 5, tags: ['food', 'value', 'staff'] })];

    renderPage('ar');

    expect(sentences()).toEqual([
      'طعام لذيذ، قيمة ممتازة وفريق ودود! أعجبتني هذه السلة المفاجئة كثيرًا.',
    ]);
  });

  it('writes the plain sentence for the rating when there is no highlight and no comment', () => {
    reviews = [review({ id: 'r1', overallRating: 2 })];

    renderPage('en');

    expect(sentences()).toEqual([
      'Disappointing experience. The bag did not meet my expectations.',
    ]);
  });

  it('shows the stored comment of a legacy review that has no highlights', () => {
    reviews = [
      review({ id: 'r1', overallRating: 4, comment: 'Le pain était encore chaud, merci !' }),
      // An old free-text keyword is not a highlight, so the comment still shows.
      review({
        id: 'r2',
        overallRating: 3,
        tags: ['foodQuality'],
        comment: 'Correct, sans plus.',
      }),
    ];

    renderPage('en');

    expect(sentences()).toEqual(['Le pain était encore chaud, merci !', 'Correct, sans plus.']);
  });

  it('writes from the highlights when a review has both highlights and a stored comment', () => {
    reviews = [
      review({
        id: 'r1',
        overallRating: 4,
        tags: ['pickup'],
        comment: 'Quick pickup! Really enjoyed this surprise bag.',
      }),
    ];

    renderPage('ar');

    expect(sentences()).toEqual(['استلام سريع! أعجبتني هذه السلة المفاجئة كثيرًا.']);
    expect(screen.queryByText('Quick pickup! Really enjoyed this surprise bag.')).toBeNull();
  });
});

describe('TrendingKeywordsPanel', () => {
  /** Each chip reads "<label><count>"; the label and count are siblings. */
  const chips = (): string[] =>
    Array.from(document.querySelectorAll('span.rounded-full.px-md')).map(
      chip => chip.textContent ?? '',
    );

  it('lists the trending highlights by their labels, dropping an unknown keyword', () => {
    keywords = [
      { keyword: 'pain chaud', count: 9 },
      { keyword: 'food', count: 7 },
      { keyword: 'pickup', count: 3 },
    ];

    renderPage('en');

    expect(screen.getByRole('heading', { name: 'Trending Keywords' })).toBeInTheDocument();
    expect(chips()).toEqual(['Delicious food7', 'Quick pickup3']);
  });

  it('labels the highlights in Arabic', () => {
    keywords = [{ keyword: 'eco', count: 4 }];

    renderPage('ar');

    expect(screen.getByRole('heading', { name: 'الكلمات الرائجة' })).toBeInTheDocument();
    expect(chips()).toEqual(['صديق للبيئة4']);
  });

  it.each<[string, TrendingKeyword[]]>([
    ['no keyword trends', []],
    ['only old free-text keywords trend', [{ keyword: 'pain chaud', count: 9 }]],
  ])('renders nothing when %s', (_case, trending) => {
    keywords = trending;

    renderPage('en');

    expect(screen.queryByRole('heading', { name: 'Trending Keywords' })).toBeNull();
    expect(chips()).toEqual([]);
  });
});
