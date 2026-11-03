/**
 * @jest-environment node
 */
/**
 * The two pages Next.js renders outside `[locale]`: the root 404 (reachable by
 * a dotted path the middleware skips, which the `[locale]` layout rejects) and
 * global-error (which replaces every layout). Both used to be English with
 * `lang="en"` and global-error offered only a retry.
 */
import { renderToStaticMarkup } from 'react-dom/server';

import { LOCALE_COOKIE } from '@/lib/locale-cookie';

import ar from '../../messages/ar.json';
import fr from '../../messages/fr.json';

let mockCookie: string | undefined;
let mockAcceptLanguage: string | null = null;
let mockPathname = '/fr/login';

jest.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === LOCALE_COOKIE && mockCookie ? { value: mockCookie } : undefined,
  }),
  headers: async () => ({
    get: (name: string) => (name === 'accept-language' ? mockAcceptLanguage : null),
  }),
}));
jest.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) => {
    const { createTranslator } = await import('next-intl');
    const messages = (await import(`../../messages/${locale}.json`)).default;
    return createTranslator({ locale, messages, namespace: namespace as 'notFoundPage' });
  },
}));
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));
jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));

import NotFound from '../not-found';
import GlobalError from '../global-error';

beforeEach(() => {
  mockCookie = undefined;
  mockAcceptLanguage = null;
  mockPathname = '/fr/login';
});

describe('root not-found', () => {
  it('answers in the saved language, with lang, dir and a way home', async () => {
    mockCookie = 'ar';
    const html = renderToStaticMarkup(await NotFound());

    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain(ar.notFoundPage.title);
    expect(html).toContain(`href="/ar"`);
    expect(html).toContain(ar.notFoundPage.ctaHome);
  });

  it("falls back to the browser's language", async () => {
    mockAcceptLanguage = 'fr-TN,fr;q=0.9,en;q=0.8';
    const html = renderToStaticMarkup(await NotFound());

    expect(html).toContain('<html lang="fr" dir="ltr">');
    expect(html).toContain(fr.notFoundPage.body);
  });
});

describe('global-error', () => {
  it('answers in the language of the URL it failed on, and offers home as well as retry', () => {
    const html = renderToStaticMarkup(
      <GlobalError error={new Error('x')} reset={() => undefined} />,
    );

    expect(html).toContain('<html lang="fr" dir="ltr">');
    expect(html).toContain('Réessayer');
    expect(html).toContain('href="/fr"');
  });

  it('is right to left in Arabic', () => {
    mockPathname = '/ar/merchant/dashboard';
    const html = renderToStaticMarkup(
      <GlobalError error={new Error('x')} reset={() => undefined} />,
    );
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain('href="/ar"');
  });

  it('defaults to English off a locale path', () => {
    mockPathname = '/wp-login.php';
    const html = renderToStaticMarkup(
      <GlobalError error={new Error('x')} reset={() => undefined} />,
    );
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('Try again');
  });
});
