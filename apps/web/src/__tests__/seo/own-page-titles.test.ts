/**
 * @jest-environment node
 *
 * Pages that showed someone else's title (live check, 2026-12-11):
 *
 * - /parcless-bag sent its French title and description to every locale.
 * - /login and /merchant-signup had no metadata, so they showed the homepage's.
 * - Every 404 showed the homepage's too: Next.js takes the head from
 *   not-found.tsx only when the page's metadata itself ends in `notFound()`.
 *
 * Each is rendered from the real locale files, in all three locales.
 */
import { createTranslator } from 'next-intl';
import type { Metadata } from 'next';

import { getCanonicalUrl } from '@/config/seo.config';
import { composePageTitle } from '@/lib/page-title';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { generateMetadata as loginMetadata } from '@/app/[locale]/(auth)/login/layout';
import { generateMetadata as signupMetadata } from '@/app/[locale]/(merchant-onboarding)/merchant-signup/layout';
import { generateMetadata as unknownPathMetadata } from '@/app/[locale]/(marketing)/[...rest]/page';
import { generateMetadata as blogPostMetadata } from '@/app/[locale]/(marketing)/blog/[slug]/page';
import { generateMetadata as cityMetadata } from '@/app/[locale]/(marketing)/locations/[city]/page';
import { generateMetadata as notFoundMetadata } from '@/app/[locale]/(marketing)/not-found';
import { generateMetadata as parclessMetadata } from '@/app/[locale]/(marketing)/parcless-bag/page';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const LOCALES = Object.keys(MESSAGES) as Locale[];

/** See title-length.test.ts: the namespace arrives as a plain string. */
const translatorFor = createTranslator as (options: {
  locale: string;
  messages: unknown;
  namespace?: string;
}) => unknown;

jest.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: Locale; namespace?: string }) =>
    translatorFor({ locale, messages: MESSAGES[locale], ...(namespace ? { namespace } : {}) }),
  setRequestLocale: () => undefined,
}));
jest.mock('next/navigation', () => ({
  ...jest.requireActual<object>('next/navigation'),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
// ESM-only renderers the blog post body uses; metadata never touches them.
jest.mock('next-mdx-remote/rsc', () => ({ MDXRemote: () => null }));
jest.mock('remark-gfm', () => () => undefined);

const params = <P extends Record<string, string>>(values: P) => ({
  params: Promise.resolve(values),
});

const titleOf = (meta: Metadata): string | undefined =>
  (meta.title as { absolute?: string } | undefined)?.absolute;

describe.each(LOCALES)('in %s', locale => {
  const m = MESSAGES[locale];

  it('/parcless-bag has the title and description of its own language', async () => {
    const meta = await parclessMetadata(params({ locale }));
    expect(titleOf(meta)).toBe(composePageTitle(m.parclessBag.meta.title));
    expect(meta.description).toBe(m.parclessBag.meta.description);
  });

  it.each([
    ['/login', loginMetadata, m.auth.loginMeta],
    ['/merchant-signup', signupMetadata, m.merchantSignup.meta],
  ] as const)(
    '%s has its own title, names itself canonical, and stays noindex',
    async (path, fn, copy) => {
      const meta = await fn(params({ locale }));
      expect(titleOf(meta)).toBe(composePageTitle(copy.title));
      expect(meta.description).toBe(copy.description);
      expect(meta.robots).toEqual({ index: false, follow: true });
      expect(meta.alternates?.canonical).toBe(getCanonicalUrl(path, locale));
    },
  );

  it('the 404 is titled "page not found", not the homepage, and is noindex', async () => {
    const meta = await notFoundMetadata(params({ locale }));
    expect(titleOf(meta)).toBe(composePageTitle(m.notFoundPage.meta.title));
    expect(meta.description).toBe(m.notFoundPage.meta.description);
    expect(meta.robots).toEqual(
      expect.objectContaining({
        index: false,
        googleBot: expect.objectContaining({ index: false }),
      }),
    );
  });
});

describe('the pages differ by language, so none is a copy of another', () => {
  it.each([
    ['parclessBag', (l: Locale) => MESSAGES[l].parclessBag.meta.title],
    ['auth.loginMeta', (l: Locale) => MESSAGES[l].auth.loginMeta.title],
    ['merchantSignup', (l: Locale) => MESSAGES[l].merchantSignup.meta.title],
    ['notFoundPage', (l: Locale) => MESSAGES[l].notFoundPage.meta.title],
  ] as const)('%s title is translated', (_name, title) => {
    expect(new Set(LOCALES.map(title)).size).toBe(LOCALES.length);
  });
});

/**
 * The 404's title only applies when the route's metadata throws `notFound()`
 * (Next 16, lib/metadata/metadata.js `getSelectedMetadata`); returning `{}`
 * kept the homepage's.
 */
describe('a route that can 404 ends its metadata in notFound()', () => {
  it('an unknown path', () => {
    expect(() => unknownPathMetadata()).toThrow('NEXT_NOT_FOUND');
  });

  it('a blog post that does not exist in that language', async () => {
    // The English slug, asked for in French: the case the live 404 came from.
    await expect(
      blogPostMetadata(params({ locale: 'fr', slug: 'how-to-collect-surprise-bag' })),
    ).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('a city we do not serve', async () => {
    await expect(cityMetadata(params({ locale: 'en', city: 'atlantis' }))).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
  });
});
