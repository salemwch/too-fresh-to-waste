'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';

import { serverMessage, serverReference } from './server-message';

/** What a page says about a failed request. */
export interface FailureCopy {
  /** The server's own reason in the page's language, or the caller's fallback when none came. */
  readonly message: string;
  /** "Reference: ERR-…", the id the API logged the failure under; null when none came. */
  readonly reference: string | null;
}

/**
 * Turns a failed request into what the page shows: the server's reason (never
 * replaced by a generic line when the server gave one) and its reference, so
 * a reader who reports the problem hands a developer the log line.
 * `fallback` is for a failure with no answer from the API (offline, a
 * timeout, a proxy error page).
 */
export function useFailureCopy(): (error: unknown, fallback: string) => FailureCopy {
  const t = useTranslations('common');
  return useCallback(
    (error: unknown, fallback: string): FailureCopy => {
      const id = serverReference(error);
      return {
        message: serverMessage(error) ?? fallback,
        reference: id === null ? null : t('errorReference', { id }),
      };
    },
    [t],
  );
}
