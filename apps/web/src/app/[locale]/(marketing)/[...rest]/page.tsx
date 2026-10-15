import { notFound } from 'next/navigation';

/**
 * Every locale path no route claims ends here (except under the protected
 * prefixes, which the middleware sends to sign-in first), so it renders the
 * marketing 404 (`../not-found.tsx`) inside the site's own header, footer and
 * locale, instead of the bare root page. Any real route outranks a catch-all,
 * so this shadows nothing. The pattern next-intl documents for a localized
 * 404: https://next-intl.dev/docs/environments/error-files
 *
 * No `metadata` here: a page that calls `notFound()` contributes none, and the
 * 404 renders with the locale layout's head (verified 2026-10-15). It answers
 * 404 with Next.js's `noindex`, so nothing indexes it.
 */
export default function UnknownMarketingPath(): never {
  notFound();
}
