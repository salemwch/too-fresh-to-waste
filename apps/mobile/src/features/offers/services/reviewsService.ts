import { apiClient, unwrapBackendResponse } from '@/services/apiClient';

import type { ReviewSummary, CreateReviewRequest, Review } from '@foodwaste/shared';

/**
 * What the app sends for a review: stars plus highlight tags, nothing else.
 *
 * `comment`, `detailedRatings` and `isRecommended` are left out on purpose. The
 * server derives the last two from the rating and the tags, and no review text
 * is written by a client any more: every screen renders the sentence from
 * rating + tags in the reader's language (`reviewDisplayText`). The backend
 * still accepts those fields from older app versions and ignores them.
 */
export type ReviewSubmission = Pick<
  CreateReviewRequest,
  'type' | 'establishmentId' | 'orderId' | 'offerId' | 'overallRating' | 'tags'
>;

export const reviewsService = {
  async getEstablishmentSummary(establishmentId: string): Promise<ReviewSummary> {
    const response = await apiClient.get(`/reviews/establishment/${establishmentId}/summary`);
    return unwrapBackendResponse<ReviewSummary>(response);
  },

  async createReview(data: ReviewSubmission): Promise<Review> {
    const response = await apiClient.post('/reviews', data);
    return unwrapBackendResponse<Review>(response);
  },
};
