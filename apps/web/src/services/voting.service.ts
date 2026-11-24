import type { ApiSchemas } from '@foodwaste/shared';
import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';
import type {
  VotingCycleRow,
  CreateCyclePayload,
  UpdateCyclePayload,
  CycleStatsData,
  AdminWinnerRow,
  PrizeClaimRow,
  UpdatePrizeClaimPayload,
} from '@/types/voting';

const VOTING_ADMIN = '/voting/admin';

export const votingAdminService = {
  /**
   * GET /voting/admin/cycles?page=&limit=
   * Paginated list of voting cycles.
   */
  listCycles(page = 1, limit = 10) {
    return apiClient.get<BackendEnvelope<VotingCycleRow[]>>(`${VOTING_ADMIN}/cycles`, {
      params: { page, limit },
    });
  },

  /**
   * POST /voting/admin/cycles
   * Create a new voting cycle in DRAFT status.
   */
  createCycle(payload: CreateCyclePayload) {
    return apiClient.post<BackendEnvelope<VotingCycleRow>>(`${VOTING_ADMIN}/cycles`, payload);
  },

  /**
   * PATCH /voting/admin/cycles/:id
   * Update a DRAFT cycle's metadata or prizes.
   */
  updateCycle(id: string, payload: UpdateCyclePayload) {
    return apiClient.patch<BackendEnvelope<VotingCycleRow>>(
      `${VOTING_ADMIN}/cycles/${id}`,
      payload,
    );
  },

  /**
   * DELETE /voting/admin/cycles/:id
   * Delete a DRAFT cycle (only allowed while in DRAFT status).
   */
  deleteCycle(id: string) {
    return apiClient.delete<BackendEnvelope<void>>(`${VOTING_ADMIN}/cycles/${id}`);
  },

  /**
   * POST /voting/admin/cycles/:id/activate
   * Transition a DRAFT cycle to ACTIVE — opens the ballot.
   */
  activateCycle(id: string) {
    return apiClient.post<BackendEnvelope<VotingCycleRow>>(`${VOTING_ADMIN}/cycles/${id}/activate`);
  },

  /**
   * POST /voting/admin/cycles/:id/archive
   * Archive a completed or cancelled cycle.
   */
  archiveCycle(id: string) {
    return apiClient.post<BackendEnvelope<VotingCycleRow>>(`${VOTING_ADMIN}/cycles/${id}/archive`);
  },

  /**
   * POST /voting/admin/cycles/:id/tally
   * Manually trigger a winner tally for the cycle.
   */
  manualTally(id: string) {
    return apiClient.post<BackendEnvelope<VotingCycleRow>>(`${VOTING_ADMIN}/cycles/${id}/tally`);
  },

  /**
   * POST /voting/admin/cycles/:id/retry-snapshot
   * Re-run the eligibility snapshot for a cycle whose snapshot failed.
   */
  retrySnapshot(id: string) {
    return apiClient.post<BackendEnvelope<{ count: number }>>(
      `${VOTING_ADMIN}/cycles/${id}/retry-snapshot`,
    );
  },

  /**
   * GET /voting/admin/cycles/:id/stats
   * Live vote tallies and participation metrics for a cycle.
   */
  getCycleStats(id: string) {
    return apiClient.get<BackendEnvelope<CycleStatsData>>(`${VOTING_ADMIN}/cycles/${id}/stats`);
  },

  /**
   * GET /voting/admin/cycles/:id/winners
   * List prize winners for a completed cycle with claim status.
   */
  getCycleWinners(id: string) {
    return apiClient.get<BackendEnvelope<AdminWinnerRow[]>>(`${VOTING_ADMIN}/cycles/${id}/winners`);
  },

  /**
   * GET /voting/admin/prize-claims?page=&limit=&status=&source=
   * Paginated list of all prize claims.
   */
  listPrizeClaims(page = 1, limit = 20, status?: string, source?: string) {
    return apiClient.get<BackendEnvelope<PrizeClaimRow[]>>(`${VOTING_ADMIN}/prize-claims`, {
      params: { page, limit, ...(status ? { status } : {}), ...(source ? { source } : {}) },
    });
  },

  /**
   * PATCH /voting/admin/prize-claims/:id
   * Update a prize claim status (verify, deliver, reject).
   */
  updatePrizeClaim(id: string, payload: UpdatePrizeClaimPayload) {
    return apiClient.patch<BackendEnvelope<PrizeClaimRow>>(
      `${VOTING_ADMIN}/prize-claims/${id}`,
      payload,
    );
  },

  /**
   * GET /voting/admin/prize-images/settings
   * Our storage's public URL prefix (null while storage is not configured) and
   * the largest picture the upload takes, in MB.
   */
  getPrizeImageSettings() {
    return apiClient.get<BackendEnvelope<ApiSchemas['PrizeImageSettingsResponseDto']>>(
      `${VOTING_ADMIN}/prize-images/settings`,
    );
  },

  /**
   * POST /voting/admin/prize-images
   * Uploads one prize picture to our storage (resized to the prize thumbnail as
   * WebP) and answers its public URL, the only prize `imageUrl` a season accepts.
   */
  uploadPrizeImage(file: File) {
    const formData = new FormData();
    formData.append('image', file);
    return apiClient.post<BackendEnvelope<ApiSchemas['PrizeImageUploadResponseDto']>>(
      `${VOTING_ADMIN}/prize-images`,
      formData,
      { headers: { 'Content-Type': 'multipart/form-data' } },
    );
  },
};
