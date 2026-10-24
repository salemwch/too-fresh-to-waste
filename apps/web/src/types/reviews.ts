// Passthroughs from @foodwaste/shared, narrowed to what web actually imports.
// Re-exporting the whole surface made this file look like the canonical home for
// review types; anything not listed here should be imported from
// @foodwaste/shared directly rather than added back.
export type { Review, ReviewSummary } from '@foodwaste/shared';

export { REPORT_REASONS } from '@foodwaste/shared';

// ─── Frontend-specific types ────────────────────────────────────────────────

/** GET /reviews/analytics - mirrors the backend `ReviewAnalytics` (reviews.service.ts). */
export interface ReviewAnalyticsResponse {
  averageRating: number;
  totalReviews: number;
  /** Keyed `rating_<stars>`, e.g. `rating_5`. */
  ratingDistribution: Record<string, number>;
  reviewTrends: Array<{ date: string; count: number; averageRating: number }>;
  engagementMetrics: {
    totalViews: number;
    totalHelpfulVotes: number;
    totalShares: number;
    averageEngagementScore: number;
  };
}

/** GET /reviews/trending/keywords: `keyword` is a highlight key. */
export interface TrendingKeyword {
  keyword: string;
  count: number;
}

export interface ReviewFilters {
  rating?: number;
  establishmentId?: string;
  page: number;
  limit: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}
