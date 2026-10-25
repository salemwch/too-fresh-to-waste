import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';

import { ReviewsPage } from '../reviews-page';

import type { ReviewAnalyticsResponse } from '@/types/reviews';

/**
 * The merchant reviews page's rating-distribution bars, drawn from the payload
 * `GET /reviews/analytics` sends. The API keys the counts by whole star,
 * `'1'..'5'`, like the public summary and the admin analytics (2026-10-25).
 * Until then it sent `rating_<stars>`, and the web ships before the API, so
 * the page reads both for one release. The page once looked the counts up
 * under keys the API did not send and drew every bar empty.
 */

let analytics: ReviewAnalyticsResponse | undefined;

jest.mock('@/hooks/use-merchant-reviews', () => ({
  useReviewAnalytics: () => ({ data: analytics, isLoading: false }),
  useMerchantReviews: () => ({
    data: { reviews: [], meta: { totalPages: 1 } },
    isLoading: false,
    isError: false,
  }),
  useTrendingKeywords: () => ({ data: [], isLoading: false }),
  useReportReview: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  useMyEstablishments: () => ({ data: [] }),
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const payload = (ratingDistribution: Record<string, number>): ReviewAnalyticsResponse => ({
  averageRating: 4.3,
  totalReviews: Object.values(ratingDistribution).reduce((a, b) => a + b, 0),
  ratingDistribution,
  reviewTrends: [],
  engagementMetrics: {
    totalViews: 0,
    totalHelpfulVotes: 0,
    totalShares: 0,
    averageEngagementScore: 0,
  },
});

/** Bar fill width per star, 5 down to 1, as drawn. */
const barWidths = (): Record<number, string> => {
  const list = screen.getByTestId('rating-distribution');
  const fills = Array.from(list.querySelectorAll<HTMLElement>('[data-rating]'));
  return Object.fromEntries(fills.map(fill => [Number(fill.dataset['rating']), fill.style.width]));
};

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <ReviewsPage />
    </NextIntlClientProvider>,
  );

describe('ReviewsPage rating distribution', () => {
  it("draws each bar from the whole-star count the API sends ('1'..'5')", () => {
    analytics = payload({ '5': 6, '4': 3, '1': 1 });

    renderPage();

    expect(barWidths()).toEqual({ 5: '60%', 4: '30%', 3: '0%', 2: '0%', 1: '10%' });
  });

  // Remove with the `rating_<stars>` fallback in reviews-page.tsx.
  it('still draws the bars from an API that has not moved yet (rating_<stars>)', () => {
    analytics = payload({ rating_5: 6, rating_4: 3, rating_1: 1 });

    renderPage();

    expect(barWidths()).toEqual({ 5: '60%', 4: '30%', 3: '0%', 2: '0%', 1: '10%' });
  });

  it('draws every bar empty when there are no reviews', () => {
    analytics = payload({});

    renderPage();

    expect(barWidths()).toEqual({ 5: '0%', 4: '0%', 3: '0%', 2: '0%', 1: '0%' });
  });
});
