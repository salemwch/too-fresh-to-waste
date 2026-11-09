import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';
import type { PlaceSuggestion, PlaceDetails } from '@/types/geolocation';

const GEO_BASE = '/geolocation';
const EST_BASE = '/establishments';

export const geolocationService = {
  /**
   * Search for places via autocomplete (Tunisia only).
   * FREE when used with session tokens.
   *
   * @param signal - Optional AbortSignal to cancel in-flight requests
   */
  autocomplete(query: string, sessionToken: string, limit = 5, signal?: AbortSignal) {
    return apiClient.get<{ data: PlaceSuggestion[] }>(`${GEO_BASE}/location/autocomplete`, {
      params: { query, sessionToken, limit },
      ...(signal ? { signal } : {}),
    });
  },

  /**
   * Get full place details by Google Place ID.
   * Concludes the session token (billed as Essentials SKU).
   */
  getPlaceDetails(placeId: string, sessionToken: string) {
    return apiClient.get<{ data: PlaceDetails }>(`${GEO_BASE}/location/details`, {
      params: { placeId, sessionToken },
    });
  },

  /**
   * The phone the listing shows (E.164), or `null`. Its own call, outside the
   * autocomplete session: phone fields are billed at a higher Places SKU, and
   * on the session's closing call they would raise the whole session to it.
   */
  getPlacePhone(placeId: string) {
    return apiClient.get<BackendEnvelope<ApiSchemas['PlacePhoneResponseDto']>>(
      `${GEO_BASE}/place-phone`,
      { params: { placeId } },
    );
  },

  /**
   * Check whether a Google Place ID is already claimed by an active,
   * admin-approved establishment.  Public — no auth required.
   */
  checkPlaceAvailability(googlePlaceId: string) {
    return apiClient.get<{ data: { available: boolean; message?: string } }>(
      `${EST_BASE}/check-place/${encodeURIComponent(googlePlaceId)}`,
    );
  },
};
