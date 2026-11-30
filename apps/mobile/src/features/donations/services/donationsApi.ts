/**
 * Donations API Service
 * Enterprise-grade API client for donation endpoints with error handling
 *
 * Architecture:
 * - Uses centralized apiClient for automatic token management
 * - Automatic token refresh on 401 errors
 * - No manual token setting required
 */

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

import type { DonationStats, UserDonationStats } from '../../../types/donations';
import { toServiceError } from '@/utils/serviceError';

/**
 * Donations API methods
 * All methods use centralized apiClient with automatic token injection and cancellation support
 */
export const donationsApi = {
  /**
   * The pool the fund shows (public endpoint, no authentication): the active
   * one, or a round stored complete before the endless rounds (status
   * season_complete, continued by the next donation). Null only before the
   * first donation ever: the API never creates one on a read.
   * @param signal - Optional AbortSignal for request cancellation
   */
  async getCurrentStats(signal?: AbortSignal): Promise<DonationStats | null> {
    try {
      const response = await apiClient.get<BackendApiResponse<DonationStats | null>>(
        '/donations/stats',
        {
          ...(signal != null && { signal }),
        },
      );
      return unwrapBackendResponse({ data: response.data }, 'donation stats');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Get user-specific donation statistics (requires auth)
   * Authentication token automatically injected by centralized apiClient
   * @param signal - Optional AbortSignal for request cancellation
   */
  async getUserStats(signal?: AbortSignal): Promise<UserDonationStats> {
    try {
      const response = await apiClient.get<BackendApiResponse<UserDonationStats>>(
        '/donations/user/stats',
        { ...(signal != null && { signal }) },
      );
      return unwrapBackendResponse({ data: response.data }, 'user donation stats');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Health check for donations service
   * @param signal - Optional AbortSignal for request cancellation
   */
  async healthCheck(signal?: AbortSignal): Promise<{ status: string; timestamp: string }> {
    try {
      const response = await apiClient.get<
        BackendApiResponse<{ status: string; timestamp: string }>
      >('/donations/health', { ...(signal != null && { signal }) });
      return unwrapBackendResponse({ data: response.data }, 'donation health check');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
