import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';
import { toServiceError } from '@/utils/serviceError';

/** The push consents, and whether the app may ask now (GET /notifications/consents). */
export type Consents = ApiSchemas['ConsentsResponseDto'];
export type FavoriteBackConsentAnswer = ApiSchemas['UpdateFavoriteBackConsentDto'];

/** The consent wording each place shows; sent with every answer as evidence of what was read. */
export const CONSENT_TEXT_VERSION = {
  first_save_sheet: 'sheet-b-v1',
  settings: 'settings-v1',
} as const satisfies Record<FavoriteBackConsentAnswer['source'], string>;

export const consentService = {
  async getConsents(signal?: AbortSignal): Promise<Consents> {
    try {
      const response = await apiClient.get<BackendApiResponse<Consents>>(
        '/notifications/consents',
        { ...(signal !== undefined && { signal }) },
      );
      return unwrapBackendResponse(response);
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /** "granted" and "revoked" also set the offers category; "not_now" waits 30 days. */
  async decideFavoriteBack(
    decision: FavoriteBackConsentAnswer['decision'],
    source: FavoriteBackConsentAnswer['source'],
  ): Promise<Consents> {
    const body: FavoriteBackConsentAnswer = {
      decision,
      source,
      textVersion: CONSENT_TEXT_VERSION[source],
    };
    try {
      const response = await apiClient.put<BackendApiResponse<Consents>>(
        '/notifications/consents/favorite-back',
        body,
      );
      return unwrapBackendResponse(response);
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
