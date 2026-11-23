import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { defaultLocale, locales, localeConfig } from '@/i18n/config';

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
 * The copy is the same `notFoundPage` messages the localized 404 uses, read on
 * the server: nothing is sent to the browser. It renders its own `<html>`
 * because the root layout is a passthrough.
 */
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
      <body
        style={{ fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: '4rem 1rem' }}
      >
        {blocks.map(({ locale, eyebrow, title, body, ctaHome }, index) => {
          // One main heading for the page; the other languages are its subheadings.
          const Heading = index === 0 ? 'h1' : 'h2';
          return (
            <section
              key={locale}
              lang={locale}
              dir={localeConfig[locale].direction}
              style={{ marginTop: index === 0 ? 0 : '3rem' }}
            >
              <p style={{ fontSize: '1rem', fontWeight: 700, color: '#1E4448' }}>{eyebrow}</p>
              <Heading
                style={{
                  fontSize: '2.25rem',
                  fontWeight: 700,
                  color: '#1E4448',
                  marginTop: '0.5rem',
                }}
              >
                {title}
              </Heading>
              <p style={{ fontSize: '1.125rem', color: '#64748b', marginTop: '0.5rem' }}>{body}</p>
              <Link
                href={`/${locale}`}
                style={{
                  display: 'inline-block',
                  marginTop: '1.5rem',
                  padding: '0.75rem 1.5rem',
                  backgroundColor: '#1E4448',
                  color: '#fff',
                  borderRadius: '0.5rem',
                  textDecoration: 'none',
                }}
              >
                {ctaHome}
              </Link>
            </section>
          );
        })}
      </body>
    </html>
  );
}
