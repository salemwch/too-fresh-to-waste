import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';
import { toServiceError } from '@/utils/serviceError';

/** The caller's race for the season's grand prize (GET /loyalty/season-progress). */
export type SeasonProgress = ApiSchemas['SeasonProgressDto'];

export const seasonProgressService = {
  /** Null when no season is in play. */
  async getSeasonProgress(signal?: AbortSignal): Promise<SeasonProgress | null> {
    try {
      const response = await apiClient.get<BackendApiResponse<SeasonProgress | null>>(
        '/loyalty/season-progress',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response, 'seasonProgress');
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /** Records that the "spot locked in" sheet was shown for the season in play. */
  async markLockedInSeen(): Promise<void> {
    try {
      await apiClient.post('/loyalty/season-progress/locked-in-seen');
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
