import type { ApiSchemas } from '@foodwaste/shared';

import { FALLBACK_LANGUAGE } from '@/i18n/fallbackLanguage';
import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';
import { toServiceError } from '@/utils/serviceError';

/** The push consents, and whether the app may ask now (GET /notifications/consents). */
export type Consents = ApiSchemas['ConsentsResponseDto'];
export type FavoriteBackConsentAnswer = ApiSchemas['UpdateFavoriteBackConsentDto'];

/**
 * The consent wording each place shows; sent with every answer as evidence of
 * what was read. v2 (2026-12-06): saved offers and shops, back or price
 * reduced (one consent, widened: `.claude/work/dynamic-pricing.md`).
 */
const CONSENT_TEXT_VERSION = {
  first_save_sheet: 'sheet-b-v2',
  settings: 'settings-v2',
} as const satisfies Record<FavoriteBackConsentAnswer['source'], string>;

/**
 * The wording and the language it was read in (`sheet-b-v2-fr`): the same
 * version reads differently in en, fr and ar. Anything but a plain language
 * code is recorded as the fallback language.
 */
export function consentTextVersion(
  source: FavoriteBackConsentAnswer['source'],
  language: string | undefined,
): string {
  const lang =
    language !== undefined && /^[a-z]{2,3}$/iu.test(language) ? language : FALLBACK_LANGUAGE;
  return `${CONSENT_TEXT_VERSION[source]}-${lang.toLowerCase()}`;
}

/** A consents answer without the favourite-back consent: read as a failed read, never as "unknown". */
class MalformedConsentsError extends Error {
  constructor() {
    super('The consents answer has no favoriteBack');
    this.name = 'MalformedConsentsError';
  }
}

/**
 * The consents a read or an answer returned, or a MalformedConsentsError when
 * the favourite-back consent is missing: the cache never holds a body its
 * `select` would throw on, and a malformed answer to a PUT is a failed save.
 */
function requireFavoriteBack(consents: Consents | null | undefined): Consents {
  if (consents?.favoriteBack == null) throw new MalformedConsentsError();
  return consents;
}

export const consentService = {
  async getConsents(signal?: AbortSignal): Promise<Consents> {
    try {
      const response = await apiClient.get<BackendApiResponse<Consents>>(
        '/notifications/consents',
        { ...(signal !== undefined && { signal }) },
      );
      return requireFavoriteBack(unwrapBackendResponse(response));
    } catch (error) {
      throw toServiceError(error);
    }
  },

  /** "granted" and "revoked" also set the offers category; "not_now" waits 30 days. */
  async decideFavoriteBack(
    decision: FavoriteBackConsentAnswer['decision'],
    source: FavoriteBackConsentAnswer['source'],
    language: string | undefined,
  ): Promise<Consents> {
    const body: FavoriteBackConsentAnswer = {
      decision,
      source,
      textVersion: consentTextVersion(source, language),
    };
    try {
      const response = await apiClient.put<BackendApiResponse<Consents>>(
        '/notifications/consents/favorite-back',
        body,
      );
      return requireFavoriteBack(unwrapBackendResponse(response));
    } catch (error) {
      throw toServiceError(error);
    }
  },
};
