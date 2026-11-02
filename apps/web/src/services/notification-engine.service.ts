import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';
import type {
  CopyPreview,
  EngineCopy,
  EngineHistory,
  EngineSettingsVersion,
  EngineStats,
  OfferCopyPreview,
  RollbackEngineSettings,
  UpdateEngineCopy,
  UpdateEngineSettings,
} from '@/types/notification-engine';

const ENGINE = '/admin/notifications/engine';

/** The admin's wording draft by locale, as the preview routes take it. */
type CopyDraft = Record<string, unknown>;

export const notificationEngineService = {
  getSettings() {
    return apiClient.get<BackendEnvelope<EngineSettingsVersion>>(`${ENGINE}/settings`);
  },

  saveSettings(payload: UpdateEngineSettings) {
    return apiClient.put<BackendEnvelope<EngineSettingsVersion>>(`${ENGINE}/settings`, payload);
  },

  getHistory(limit: number) {
    return apiClient.get<BackendEnvelope<EngineHistory>>(`${ENGINE}/history`, {
      params: { limit },
    });
  },

  rollback(version: number, payload: RollbackEngineSettings) {
    return apiClient.post<BackendEnvelope<EngineSettingsVersion>>(
      `${ENGINE}/rollback/${version}`,
      payload,
    );
  },

  getStats(from: string, to: string) {
    return apiClient.get<BackendEnvelope<EngineStats>>(`${ENGINE}/stats`, {
      params: { from, to },
    });
  },

  getCopy() {
    return apiClient.get<BackendEnvelope<EngineCopy>>(`${ENGINE}/copy/favorite-back`);
  },

  saveCopy(payload: UpdateEngineCopy) {
    return apiClient.put<BackendEnvelope<EngineCopy>>(`${ENGINE}/copy/favorite-back`, payload);
  },

  /** A read, sent as POST because it carries the draft; the query's signal cancels a superseded one. */
  previewExamples(copy: CopyDraft, signal?: AbortSignal) {
    return apiClient.post<BackendEnvelope<CopyPreview>>(
      `${ENGINE}/copy/favorite-back/preview`,
      { copy },
      signal ? { signal } : {},
    );
  },

  previewOffer(offerId: string, copy: CopyDraft, signal?: AbortSignal) {
    return apiClient.post<BackendEnvelope<OfferCopyPreview>>(
      `${ENGINE}/copy/favorite-back/preview/${offerId}`,
      { copy },
      signal ? { signal } : {},
    );
  },
};
