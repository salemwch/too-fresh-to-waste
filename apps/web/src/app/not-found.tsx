import Link from 'next/link';
import { cookies, headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';

import { localeConfig } from '@/i18n/config';
import { LOCALE_COOKIE } from '@/lib/locale-cookie';
import { negotiateLocale } from '@/lib/request-locale';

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
 * There is no locale in that URL, so it is negotiated from the saved choice
 * and the browser's languages. The copy is the same `notFoundPage` messages
 * the localized 404 uses, read on the server: nothing is sent to the browser.
 * It renders its own `<html>` because the root layout is a passthrough.
 */
export default async function NotFound() {
  const locale = negotiateLocale(
    (await cookies()).get(LOCALE_COOKIE)?.value,
    (await headers()).get('accept-language'),
  );
  const t = await getTranslations({ locale, namespace: 'notFoundPage' });

  return (
    <html lang={locale} dir={localeConfig[locale].direction}>
      <body
        style={{ fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: '4rem 1rem' }}
      >
        <p style={{ fontSize: '1rem', fontWeight: 700, color: '#1E4448' }}>{t('eyebrow')}</p>
        <h1 style={{ fontSize: '2.25rem', fontWeight: 700, color: '#1E4448', marginTop: '0.5rem' }}>
          {t('title')}
        </h1>
        <p style={{ fontSize: '1.125rem', color: '#64748b', marginTop: '0.5rem' }}>{t('body')}</p>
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
          {t('ctaHome')}
        </Link>
      </body>
    </html>
  );
}
