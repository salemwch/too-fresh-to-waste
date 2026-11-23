/**
 * @jest-environment node
 */
/**
 * The two pages Next.js renders outside `[locale]`: the root 404 (reachable by
 * a dotted path the middleware skips, which the `[locale]` layout rejects) and
 * global-error (which replaces every layout). Both used to be English with
 * `lang="en"` and global-error offered only a retry.
 *
 * The root 404 is rendered in every page's tree, so it must not read the
 * request: reading the locale cookie there made every page on the site render
 * per request (2026-11-03 to 2026-11-23). The request APIs below throw.
 */
import { renderToStaticMarkup } from 'react-dom/server';

import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';

let mockPathname = '/fr/login';

jest.mock('next/headers', () => ({
  cookies: () => {
    throw new Error('the root 404 read cookies()');
  },
  headers: () => {
    throw new Error('the root 404 read headers()');
  },
  draftMode: () => {
    throw new Error('the root 404 read draftMode()');
  },
}));
jest.mock('next/server', () => ({
  connection: () => {
    throw new Error('the root 404 called connection()');
  },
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
  mockPathname = '/fr/login';
});

describe('root not-found', () => {
  it('says it in all three languages, each with its own lang, dir and way home', async () => {
    const html = renderToStaticMarkup(await NotFound());

    expect(html).toContain('<html lang="en" dir="ltr">');
    for (const [locale, dir, messages] of [
      ['en', 'ltr', en],
      ['fr', 'ltr', fr],
      ['ar', 'rtl', ar],
    ] as const) {
      expect(html).toContain(`lang="${locale}" dir="${dir}"`);
      expect(html).toContain(messages.notFoundPage.title);
      expect(html).toContain(messages.notFoundPage.body);
      expect(html).toContain(`href="/${locale}"`);
      expect(html).toContain(messages.notFoundPage.ctaHome);
    }
  });

  it('has one main heading', async () => {
    const html = renderToStaticMarkup(await NotFound());
    expect(html.match(/<h1/g)).toHaveLength(1);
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
