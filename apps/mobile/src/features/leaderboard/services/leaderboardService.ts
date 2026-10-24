import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

import type { HeroWallChoice, HeroWallConsentUpdate } from '@/features/loyalty/types/loyalty.types';

import type {
  LeaderboardResponse,
  LeaderboardNeighborhoodResponse,
} from '../types/leaderboard.types';
import { toServiceError } from '@/utils/serviceError';

/**
 * The photo switch only exists inside the main one: `optedIn: false` always
 * goes out with `showPhoto: false`. Applied at the one place a choice leaves
 * the app, so no caller can send the forbidden `off + photo` state.
 */
export const normaliseHeroWallChoice = (choice: HeroWallChoice): HeroWallChoice => ({
  optedIn: choice.optedIn,
  showPhoto: choice.optedIn && choice.showPhoto,
});

export const leaderboardService = {
  async getLeaderboard(limit = 50, offset = 0, signal?: AbortSignal): Promise<LeaderboardResponse> {
    try {
      const response = await apiClient.get<BackendApiResponse<LeaderboardResponse>>(
        `/loyalty/leaderboard?limit=${limit}&offset=${offset}`,
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'leaderboard');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  async getNeighborhood(signal?: AbortSignal): Promise<LeaderboardNeighborhoodResponse> {
    try {
      const response = await apiClient.get<BackendApiResponse<LeaderboardNeighborhoodResponse>>(
        '/loyalty/leaderboard/neighborhood',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'neighborhood');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  async updateLeaderboardConsent(showRealName: boolean): Promise<void> {
    try {
      await apiClient.patch('/loyalty/leaderboard-consent', { showRealName });
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /**
   * Heroes Wall consent. Lives beside the leaderboard consent because both are
   * the loyalty account's public-display switches. Sends the whole consent
   * every time, normalised.
   */
  async updateHeroWallConsent(choice: HeroWallChoice): Promise<HeroWallConsentUpdate> {
    try {
      const response = await apiClient.patch<BackendApiResponse<HeroWallConsentUpdate>>(
        '/loyalty/hero-wall',
        normaliseHeroWallChoice(choice),
      );
      return unwrapBackendResponse(response, 'hero wall consent');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
