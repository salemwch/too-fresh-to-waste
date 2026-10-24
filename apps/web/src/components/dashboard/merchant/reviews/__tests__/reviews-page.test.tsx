import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';

import { ReviewsPage } from '../reviews-page';

import type { ReviewAnalyticsResponse } from '@/types/reviews';

/**
 * The merchant reviews page's rating-distribution bars, drawn from the payload
 * `GET /reviews/analytics` actually sends: counts keyed `rating_<stars>`. The
 * page used to look the counts up as `'5'`, `'4'`, ..., found none, and drew
 * every bar empty.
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
  it('draws each bar from the rating_<stars> count the backend sends', () => {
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
