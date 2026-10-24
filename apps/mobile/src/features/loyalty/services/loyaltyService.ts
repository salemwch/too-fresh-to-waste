/**
 * Loyalty Service
 * API integration for loyalty endpoints.
 *
 * Endpoints:
 *   GET  /loyalty/account       → LoyaltyAccount
 *   GET  /loyalty/gamification  → GamificationStats
 *   POST /loyalty/login-streak  → LoginStreakResponse
 */

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

import type {
  LoyaltyAccount,
  GamificationStats,
  LoginStreakResponse,
  ReferralLinkResponse,
} from '../types/loyalty.types';
import { toServiceError } from '@/utils/serviceError';

export const loyaltyService = {
  /**
   * Get the authenticated user's loyalty account
   */
  async getAccount(signal?: AbortSignal): Promise<LoyaltyAccount> {
    try {
      const response = await apiClient.get<BackendApiResponse<LoyaltyAccount>>('/loyalty/account', {
        ...(signal !== undefined && { signal }),
      });
      return unwrapBackendResponse(response, 'loyalty account');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Get gamification stats (streaks, referrals, reviews)
   */
  async getGamification(signal?: AbortSignal): Promise<GamificationStats> {
    try {
      const response = await apiClient.get<BackendApiResponse<GamificationStats>>(
        '/loyalty/gamification',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'gamification stats');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Record a daily login (fire-and-forget, awards 2 pts/day up to 120 per season)
   */
  async recordLoginStreak(signal?: AbortSignal): Promise<LoginStreakResponse> {
    try {
      const response = await apiClient.post<BackendApiResponse<LoginStreakResponse>>(
        '/loyalty/login-streak',
        {},
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'login streak');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Get the authenticated user's personal referral link
   */
  async getReferralLink(signal?: AbortSignal): Promise<ReferralLinkResponse> {
    try {
      const response = await apiClient.get<BackendApiResponse<ReferralLinkResponse>>(
        '/loyalty/referral-link',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'referral link');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
