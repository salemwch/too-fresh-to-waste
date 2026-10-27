import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';
import { toServiceError } from '@/utils/serviceError';

/**
 * The customer's link box (GET /social-posts/me): their latest bag that
 * reached them, whether a link can be sent for it now, the last link sent for
 * it, and the points each way of reviewing earns.
 */
export type SocialPostBox = ApiSchemas['SocialPostBoxDto'];
export type SocialPostClaimView = ApiSchemas['SocialPostClaimViewDto'];
export type SocialPostPoints = ApiSchemas['SocialPostPointsDto'];
export type SubmitSocialPost = ApiSchemas['SubmitSocialPostDto'];

export const socialPostsService = {
  async getBox(signal?: AbortSignal): Promise<SocialPostBox> {
    try {
      const response = await apiClient.get<BackendApiResponse<SocialPostBox>>('/social-posts/me', {
        ...(signal !== undefined && { signal }),
      });
      return unwrapBackendResponse(response, 'socialPostBox');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /** Sends a post link for the box's bag. The error is the server's own copy. */
  async submit(body: SubmitSocialPost): Promise<SocialPostClaimView> {
    try {
      const response = await apiClient.post<BackendApiResponse<SocialPostClaimView>>(
        '/social-posts',
        body,
      );
      return unwrapBackendResponse(response, 'socialPostClaim');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
