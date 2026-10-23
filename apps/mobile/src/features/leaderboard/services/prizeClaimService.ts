import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

import type { PrizeClaimResponse, PrizeClaimStatusResponse } from '@foodwaste/shared';
import { toServiceError } from '@/utils/serviceError';

export const prizeClaimService = {
  async getClaimStatus(signal?: AbortSignal): Promise<PrizeClaimStatusResponse> {
    try {
      const response = await apiClient.get<BackendApiResponse<PrizeClaimStatusResponse>>(
        '/loyalty/prize-claim/status',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'prizeClaimStatus');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  async claimDiscount(establishmentId: string): Promise<PrizeClaimResponse> {
    try {
      const response = await apiClient.post<BackendApiResponse<PrizeClaimResponse>>(
        '/loyalty/prize-claim/discount',
        { establishmentId },
      );
      return unwrapBackendResponse(response, 'prizeClaimDiscount');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
