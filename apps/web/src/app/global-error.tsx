'use client';
import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

import { defaultLocale, localeConfig, type Locale } from '@/i18n/config';
import { BRAND_PRIMARY_HEX, STANDALONE_TOKEN_COLORS as TOKENS } from '@/lib/brand-colors';
import { localeOfPath } from '@/lib/request-locale';

/**
 * The page's copy, in the three languages, kept here rather than in the
 * message files on purpose.
 *
 * global-error replaces the root layout, so no translation provider exists
 * when it renders, and it must work when anything else has failed - including
 * loading messages. Importing a locale file would put the whole of it (every
 * namespace, three times) into this client bundle for four strings. The
 * `Record<Locale, ...>` type keeps all three languages complete.
 */
const COPY: Record<Locale, { title: string; body: string; retry: string; home: string }> = {
  en: {
    title: 'Something went wrong',
    body: 'The page could not be displayed. Try again, or go back to the home page.',
    retry: 'Try again',
    home: 'Go to the home page',
  },
  fr: {
    title: 'Un problème est survenu',
    body: "La page n'a pas pu s'afficher. Réessayez, ou revenez à l'accueil.",
    retry: 'Réessayer',
    home: "Revenir à l'accueil",
  },
  ar: {
    title: 'حدث خطأ ما',
    body: 'تعذّر عرض الصفحة. أعد المحاولة، أو عُد إلى الصفحة الرئيسية.',
    retry: 'أعد المحاولة',
    home: 'العودة إلى الصفحة الرئيسية',
  },
};

// global-error.tsx catches unhandled errors from the root layout tree.
// It must render its own <html> and <body> because the normal layout is unavailable.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // The locale is in the URL the error happened on (`/fr/...`).
  const locale = localeOfPath(usePathname()) ?? defaultLocale;
  const copy = COPY[locale];

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang={locale} dir={localeConfig[locale].direction}>
      <body
        style={{ fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: '4rem 1rem' }}
      >
        <h1 style={{ fontSize: '2.25rem', fontWeight: 700, color: TOKENS.destructive }}>
          {copy.title}
        </h1>
        <p style={{ fontSize: '1.125rem', color: TOKENS['muted-foreground'], marginTop: '0.5rem' }}>
          {copy.body}
        </p>
        <div
          style={{
            marginTop: '1.5rem',
            display: 'flex',
            gap: '0.75rem',
            justifyContent: 'center',
            flexWrap: 'wrap',
          }}
        >
          <button
            type='button'
            onClick={() => reset()}
            style={{
              minHeight: '44px',
              padding: '0.625rem 1.5rem',
              backgroundColor: BRAND_PRIMARY_HEX,
              color: TOKENS['primary-foreground'],
              borderRadius: '0.5rem',
              border: 'none',
              cursor: 'pointer',
              fontSize: '1rem',
            }}
          >
            {copy.retry}
          </button>
          {/* A plain anchor: a full load is the way out of a broken app tree. */}
          <a
            href={`/${locale}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              minHeight: '44px',
              padding: '0 1.5rem',
              color: BRAND_PRIMARY_HEX,
              border: `1px solid ${BRAND_PRIMARY_HEX}`,
              borderRadius: '0.5rem',
              textDecoration: 'none',
              fontSize: '1rem',
            }}
          >
            {copy.home}
          </a>
        </div>
      </body>
    </html>
  );
}
