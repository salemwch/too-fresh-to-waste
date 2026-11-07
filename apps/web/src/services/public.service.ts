import type { ApiSchemas } from '@foodwaste/shared';

import type { BackendEnvelope } from '@/types/dashboard';
import type {
  JoinWaitlistPayload,
  PublicHeroWall,
  PublicImpact,
  PublicSeason,
  PublicZone,
} from '@/types/public';

/**
 * The shared client, loaded on first use. These endpoints serve the marketing
 * pages, whose first load should not carry axios: imported statically, this
 * service put it on the home page through `RolloutMap` (2026-10-27). One client
 * still owns the base URL, credentials, locale header and error shape.
 */
const loadClient = () => import('@/lib/api-client').then(module => module.apiClient);

/**
 * The unauthenticated marketing endpoints.
 *
 * Thin wrappers over `apiClient`, matching the service pattern used by the
 * dashboard. These routes carry no session, but the shared client is still the
 * right seam — it owns the base URL and the response envelope.
 */
export const publicService = {
  async getImpact() {
    const api = await loadClient();
    const response = await api.get<BackendEnvelope<PublicImpact>>('/public/impact');
    return response;
  },

  async getZones() {
    const api = await loadClient();
    const response = await api.get<BackendEnvelope<PublicZone[]>>('/public/geozones');
    return response;
  },

  /** `data` is null between seasons. */
  async getSeason() {
    const api = await loadClient();
    const response = await api.get<BackendEnvelope<PublicSeason | null>>('/public/season');
    return response;
  },

  /** Not under `/public`: that controller returns counts only, never people. */
  async getHeroes() {
    const api = await loadClient();
    const response = await api.get<BackendEnvelope<PublicHeroWall>>('/heroes');
    return response;
  },

  /** The server switches (`GET /config/features`); the API enforces each one itself. */
  async getFeatures() {
    const api = await loadClient();
    const response =
      await api.get<BackendEnvelope<ApiSchemas['FeaturesResponseDto']>>('/config/features');
    return response;
  },

  async joinWaitlist(payload: JoinWaitlistPayload) {
    const api = await loadClient();
    const response = await api.post<BackendEnvelope<null>>('/public/waitlist', payload);
    return response;
  },
};
