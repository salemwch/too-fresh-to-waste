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

import type { ApiSchemas } from '@foodwaste/shared';

/** `GET /donations/me/pending`: the caller's gifts waiting for their goal. */
export type PendingDonations = ApiSchemas['PendingDonationsResponseDto'];
/** `POST /donations/me/choice`: what the choice gave its goal. */
export type DonationChoice = ApiSchemas['DonationChoiceResponseDto'];
/** A goal as the API names it. */
export type DonationGoal = ApiSchemas['ChooseDonationGoalDto']['category'];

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
   * The signed-in customer's gifts still waiting for their goal (consumers
   * only): how many, their total, the first deadline, and where the sequence
   * rule would send them now.
   * @param signal - Optional AbortSignal for request cancellation
   */
  async getPending(signal?: AbortSignal): Promise<PendingDonations> {
    try {
      const response = await apiClient.get<BackendApiResponse<PendingDonations>>(
        '/donations/me/pending',
        { ...(signal != null && { signal }) },
      );
      return unwrapBackendResponse({ data: response.data }, 'pending donations');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Gives every waiting gift of the customer the goal named. Final; a 409
   * `DONATION_NOTHING_PENDING` means none was waiting any more.
   * No AbortController: the answer moves money and must not be cut off.
   */
  async chooseGoal(category: DonationGoal): Promise<DonationChoice> {
    try {
      const body: ApiSchemas['ChooseDonationGoalDto'] = { category };
      const response = await apiClient.post<BackendApiResponse<DonationChoice>>(
        '/donations/me/choice',
        body,
      );
      return unwrapBackendResponse({ data: response.data }, 'donation goal choice');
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
