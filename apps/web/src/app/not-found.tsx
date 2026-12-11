import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { defaultLocale, locales, localeConfig } from '@/i18n/config';
import { BRAND_PRIMARY_HEX, STANDALONE_TOKEN_COLORS as TOKENS } from '@/lib/brand-colors';

/**
 * The 404 for a URL that never reaches `[locale]`.
 *
 * Every locale path has its own, translated 404 - `[locale]/(marketing)/[...rest]`
 * catches unknown paths and renders `(marketing)/not-found.tsx`. This one is
 * still reachable: a path the middleware matcher skips (anything with a dot,
 * such as `/wp-login.php` or `/old-page.html`) is never given a locale prefix,
 * lands on `[locale]` with an invalid locale, and the `[locale]` layout calls
 * `notFound()`, which renders this root boundary.
 *
 * There is no locale in that URL, so it says so in all three languages, each
 * block with its own `lang` and `dir`. It reads nothing from the request on
 * purpose: Next.js renders this boundary in every page's tree, so reading the
 * locale cookie or `Accept-Language` here (as it did from 2026-11-03) made
 * every page on the site render per request, and the first visit after a quiet
 * spell waited up to a minute (2026-11-23). `scripts/check-static-routes.mjs`
 * fails the build if a page goes per-request again.
 *
 * For the same reason it is kept small: it rides in every page's payload. The
 * copy is the same `notFoundPage` messages the localized 404 uses, read on the
 * server. It renders its own `<html>` because the root layout is a passthrough.
 */

/**
 * Once, not inline on each block. No stylesheet reaches this page, so the
 * colours are by value, as in `global-error.tsx`.
 */
const STYLES = [
  `body{font-family:system-ui,sans-serif;text-align:center;padding:4rem 1rem;color:${BRAND_PRIMARY_HEX}}`,
  'section+section{margin-top:3rem}',
  'section>p:first-child{font-weight:700}',
  'h1,h2{font-size:2.25rem;margin:.5rem 0 0}',
  `section>p+p{font-size:1.125rem;color:${TOKENS['muted-foreground']};margin-top:.5rem}`,
  `a{display:inline-block;margin-top:1.5rem;padding:.75rem 1.5rem;background:${BRAND_PRIMARY_HEX};color:${TOKENS['primary-foreground']};border-radius:.5rem;text-decoration:none}`,
].join('');

export default async function NotFound() {
  const blocks = await Promise.all(
    locales.map(async locale => {
      const t = await getTranslations({ locale, namespace: 'notFoundPage' });
      return {
        locale,
        eyebrow: t('eyebrow'),
        title: t('title'),
        body: t('body'),
        ctaHome: t('ctaHome'),
      };
    }),
  );

  return (
    <html lang={defaultLocale} dir={localeConfig[defaultLocale].direction}>
      <head>
        <style>{STYLES}</style>
      </head>
      <body>
        {blocks.map(({ locale, eyebrow, title, body, ctaHome }, index) => {
          // One main heading for the page; the other languages are its subheadings.
          const Heading = index === 0 ? 'h1' : 'h2';
          return (
            <section key={locale} lang={locale} dir={localeConfig[locale].direction}>
              <p>{eyebrow}</p>
              <Heading>{title}</Heading>
              <p>{body}</p>
              <Link href={`/${locale}`}>{ctaHome}</Link>
            </section>
          );
        })}
      </body>
    </html>
  );
}
