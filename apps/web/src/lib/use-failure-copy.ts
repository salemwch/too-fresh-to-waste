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

/** What the server said about a failed request, before any fallback. */
export interface ServerFailure {
  /** The server's own reason in the page's language; null when no answer came. */
  readonly message: string | null;
  /** "Reference: ERR-…"; null when no answer came. */
  readonly reference: string | null;
}

/**
 * The server's reason and reference with no fallback put in, for a page whose
 * own line is not a plain string (rich text with a link): it shows
 * `message ?? <its own line>`. Every other page uses `useFailureCopy`.
 */
export function useServerFailure(): (error: unknown) => ServerFailure {
  const t = useTranslations('common');
  return useCallback(
    (error: unknown): ServerFailure => {
      const id = serverReference(error);
      return {
        message: serverMessage(error),
        reference: id === null ? null : t('errorReference', { id }),
      };
    },
    [t],
  );
}

/**
 * Turns a failed request into what the page shows: the server's reason (never
 * replaced by a generic line when the server gave one) and its reference, so
 * a reader who reports the problem hands a developer the log line.
 * `fallback` is for a failure with no answer from the API (offline, a
 * timeout, a proxy error page).
 */
export function useFailureCopy(): (error: unknown, fallback: string) => FailureCopy {
  const said = useServerFailure();
  return useCallback(
    (error: unknown, fallback: string): FailureCopy => {
      const { message, reference } = said(error);
      return { message: message ?? fallback, reference };
    },
    [said],
  );
}
