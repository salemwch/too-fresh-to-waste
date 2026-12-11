import { notFound } from 'next/navigation';

/**
 * Every locale path no route claims ends here (except under the protected
 * prefixes, which the middleware sends to sign-in first), so it renders the
 * marketing 404 (`../not-found.tsx`) inside the site's own header, footer and
 * locale, instead of the bare root page. Any real route outranks a catch-all,
 * so this shadows nothing. The pattern next-intl documents for a localized
 * 404: https://next-intl.dev/docs/environments/error-files
 *
 * Its metadata calls `notFound()` too: only then does Next.js take the head
 * from `../not-found.tsx` (the "page not found" title). A page that 404s from
 * its body alone keeps the locale layout's head, the homepage title, which is
 * what this route showed until 2026-12-11. It answers 404 with Next.js's
 * `noindex`, so nothing indexes it.
 */
export function generateMetadata(): never {
  notFound();
}

export default function UnknownMarketingPath(): never {
  notFound();
}
