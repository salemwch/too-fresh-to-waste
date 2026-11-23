/**
 * @jest-environment node
 *
 * Every URL the sitemap advertises renders a `<title>` of at most 70
 * characters.
 *
 * Bing Webmaster Tools flagged the homepage "Title too long" (2026-10-16): the
 * layout template appended " | Too Fresh To Waste Tunisia" to a title that
 * already began with the brand. Checking every sitemap URL found 57 of 86 over
 * the limit for the same reason. This test renders each page's metadata the
 * way Next.js does - the page's title through the layout's template unless the
 * page marks it absolute - so a new page, a new post or a longer translation
 * fails here instead of in a webmaster report.
 */
import { createTranslator } from 'next-intl';
import type { Metadata } from 'next';

import { staticSitemapEntries } from '@/lib/sitemap-entries';
import { generateMetadata as layoutMetadata } from '@/app/[locale]/layout';
import { seoConfig } from '@/config/seo.config';
import { MAX_TITLE_LENGTH, TITLE_BRAND, composePageTitle, titleLength } from '@/lib/page-title';

import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import ar from '@/messages/ar.json';

const MESSAGES = { en, fr, ar } as const;

/**
 * createTranslator types `namespace` as a literal key of the messages, but the
 * mock receives it as a plain string from whichever page is under test. Safe
 * because next-intl resolves the namespace at runtime and throws on an unknown
 * one, which would fail the test.
 */
const translatorFor = createTranslator as (options: {
  locale: string;
  messages: unknown;
  namespace?: string;
}) => unknown;

// The pages read their copy through next-intl's request-scoped server API,
// which needs the Next.js plugin to find its config. Serve the same message
// files through next-intl's own translator instead, so the titles under test
// are the real translated strings.
jest.mock('next-intl/server', () => ({
  getTranslations: async ({
    locale,
    namespace,
  }: {
    locale: 'en' | 'fr' | 'ar';
    namespace?: string;
  }) => translatorFor({ locale, messages: MESSAGES[locale], ...(namespace ? { namespace } : {}) }),
  setRequestLocale: () => undefined,
}));

// ESM-only renderers the blog post body uses; metadata never touches them.
jest.mock('next-mdx-remote/rsc', () => ({ MDXRemote: () => null }));
jest.mock('remark-gfm', () => () => undefined);

type MetadataFn = (props: { params: Promise<Record<string, string>> }) => Promise<Metadata>;

const MARKETING = '@/app/[locale]/(marketing)';

/** The module whose `generateMetadata` owns a path's title, and its params. */
function resolveRoute(path: string): { modules: string[]; params: Record<string, string> } {
  const blog = path.match(/^\/blog\/(.+)$/);
  if (blog)
    return { modules: [`${MARKETING}/blog/[slug]/page`], params: { slug: blog[1] as string } };

  const city = path.match(/^\/locations\/(.+)$/);
  if (city)
    return { modules: [`${MARKETING}/locations/[city]/page`], params: { city: city[1] as string } };

  // A 'use client' page gets its metadata from a co-located server layout.
  return { modules: [`${MARKETING}${path}/page`, `${MARKETING}${path}/layout`], params: {} };
}

async function loadMetadataFn(modules: string[]): Promise<MetadataFn> {
  for (const name of modules) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- path chosen per URL
    const mod = require(name) as { generateMetadata?: MetadataFn };
    if (mod.generateMetadata) return mod.generateMetadata;
  }
  throw new Error(`No generateMetadata in ${modules.join(' or ')}`);
}

/** What Next.js writes into `<title>` for a page title under a layout template. */
function renderTitle(title: Metadata['title'], template: string): string {
  if (typeof title === 'string') return template.replace('%s', title);
  if (title && typeof title === 'object' && 'absolute' in title && title.absolute) {
    return title.absolute;
  }
  throw new Error(`Page sets no title: ${JSON.stringify(title)}`);
}

const URL_RE = new RegExp(`^${seoConfig.url}/(en|fr|ar)(/.*)?$`);

const cases = staticSitemapEntries().map(entry => {
  const match = entry.url.match(URL_RE);
  if (!match) throw new Error(`Unexpected sitemap URL ${entry.url}`);
  return { url: entry.url, locale: match[1] as string, path: decodeURIComponent(match[2] ?? '') };
});

describe('rendered <title> for every sitemap URL', () => {
  it('covers the whole sitemap', () => {
    expect(cases.length).toBeGreaterThan(50);
  });

  it.each(cases)(`$url is at most ${MAX_TITLE_LENGTH} characters`, async ({ locale, path }) => {
    const { modules, params } = resolveRoute(path);
    const pageFn = await loadMetadataFn(modules);

    const [page, layout] = await Promise.all([
      pageFn({ params: Promise.resolve({ locale, ...params }) }),
      layoutMetadata({ params: Promise.resolve({ locale }) }),
    ]);
    const template = (layout.title as { template: string }).template;
    const rendered = renderTitle(page.title, template);

    // The title in the failure message says which copy to shorten.
    expect({ rendered, tooLong: titleLength(rendered) > MAX_TITLE_LENGTH }).toEqual({
      rendered,
      tooLong: false,
    });
    // Saying the brand twice spends the budget on a repeat.
    expect(rendered.split(TITLE_BRAND).length - 1).toBeLessThanOrEqual(1);
  });
});

describe('titles across the sitemap', () => {
  it('no two URLs in the same locale share a title', async () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];

    for (const { url, locale, path } of cases) {
      const { modules, params } = resolveRoute(path);
      const page = await (
        await loadMetadataFn(modules)
      )({
        params: Promise.resolve({ locale, ...params }),
      });
      const key = `${locale}:${JSON.stringify(page.title)}`;
      const first = seen.get(key);
      if (first) duplicates.push(`${first} = ${url}`);
      else seen.set(key, url);
    }

    // Identical titles make search engines pick one page and drop the other.
    expect(duplicates).toEqual([]);
  });
});

describe('composePageTitle', () => {
  it('appends the brand when it fits', () => {
    expect(composePageTitle('Careers')).toBe(`Careers | ${TITLE_BRAND}`);
  });

  it('keeps a title that already names the brand as written', () => {
    const title = `${TITLE_BRAND} - Reduce Food Waste, Save Money`;
    expect(composePageTitle(title)).toBe(title);
  });

  it('appends the brand at exactly the limit', () => {
    const suffix = ` | ${TITLE_BRAND}`;
    const title = 'a'.repeat(MAX_TITLE_LENGTH - suffix.length);
    expect(titleLength(composePageTitle(title))).toBe(MAX_TITLE_LENGTH);
    expect(composePageTitle(title)).toBe(`${title}${suffix}`);
  });

  it('keeps the title bare one character past the limit', () => {
    const suffix = ` | ${TITLE_BRAND}`;
    const title = 'a'.repeat(MAX_TITLE_LENGTH - suffix.length + 1);
    expect(composePageTitle(title)).toBe(title);
  });

  it('counts an accented letter as one character, not two code units', () => {
    // 'é' written as e + combining acute is two code points; precomposed is one.
    expect(titleLength('Économisez')).toBe(10);
  });
});
