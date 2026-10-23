/**
 * Voting Prize Service
 * API integration for voting prize endpoints.
 *
 * Endpoints:
 *   GET  /voting/my-prize      → VotingPrizeStatusResponse (winner status + claim state)
 *   POST /voting/claim-prize   → VotingPrizeStatusResponse (updated after claim)
 */

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

import type { VotingPrizeStatusResponse } from '@foodwaste/shared';
import { toServiceError } from '@/utils/serviceError';

export const votingPrizeService = {
  /**
   * Fetch the logged-in user's voting prize status for the most recently
   * completed cycle. Passes an AbortSignal so TanStack Query can cancel on
   * unmount (GET is safe to abort).
   */
  async getMyPrize(signal?: AbortSignal): Promise<VotingPrizeStatusResponse> {
    try {
      const response = await apiClient.get<BackendApiResponse<VotingPrizeStatusResponse>>(
        '/voting/my-prize',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'voting prize status');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Claim the grand prize the community voted for.
   *
   * Takes no establishment: the grand prize is a physical item an admin
   * delivers — a scooter, a hotel stay, a gym year — not a voucher redeemed at
   * a business. Choosing a business applies only to the discount that everyone
   * outside the top ranks receives.
   *
   * Fire-and-forget POST — intentionally takes NO AbortSignal (project rule:
   * no AbortController on fire-and-forget mutations).
   */
  async claimPrize(): Promise<VotingPrizeStatusResponse> {
    try {
      const response =
        await apiClient.post<BackendApiResponse<VotingPrizeStatusResponse>>('/voting/claim-prize');
      return unwrapBackendResponse(response, 'voting prize claim');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
