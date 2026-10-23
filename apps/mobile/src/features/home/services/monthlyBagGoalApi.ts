/**
 * Community Goal API Service
 * Fetches community bag goal statistics (public endpoint, no auth required)
 *
 * Pattern: mirrors donationsApi.ts exactly
 */

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

import type { MonthlyBagGoalStats } from '@foodwaste/shared';
import { toServiceError } from '@/utils/serviceError';

export const monthlyBagGoalApi = {
  /**
   * Get community bag goal statistics (public endpoint)
   * @param signal — AbortSignal for TanStack Query cancellation
   */
  async getStats(signal?: AbortSignal): Promise<MonthlyBagGoalStats> {
    try {
      const response = await apiClient.get<BackendApiResponse<MonthlyBagGoalStats>>(
        '/community-goal/stats',
        { ...(signal != null && { signal }) },
      );
      return unwrapBackendResponse({ data: response.data }, 'community goal stats');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
