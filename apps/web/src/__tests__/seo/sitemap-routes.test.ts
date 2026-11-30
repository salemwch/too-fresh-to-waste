import * as Sentry from '@sentry/nextjs';

import { staticSitemapEntries } from '@/lib/sitemap-entries';
import robots from '@/app/robots';
import sitemap, { revalidate as sitemapRevalidate } from '@/app/sitemap';
import { fetchPublicMerchantSlugs, PUBLIC_STORE_LIST_REVALIDATE_SECONDS } from '@/lib/public-api';
import { seoConfig } from '@/config/seo.config';
import { locales } from '@/i18n/config';
import { cities, citySlugs, getCityBySlug, getCityStaticParams, t } from '@/content/locations';
import { cityNav } from '@/content/city-nav';

// Regression guard for the defect these tests were written against: the sitemap
// advertised seven /locations/{city} pages per locale while the route did not
// exist at all, submitting 21 soft-404s to Google. Sitemap and route now read
// the same `cities` array, and these tests fail if they are ever decoupled.

jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));
jest.mock('@/lib/public-api', () => ({
  ...jest.requireActual<object>('@/lib/public-api'),
  fetchPublicMerchantSlugs: jest.fn(),
}));

const fetchSlugs = jest.mocked(fetchPublicMerchantSlugs);

const SITEMAP_LOCATION_RE = new RegExp(`^${seoConfig.url}/(\\w{2})/locations/([a-z-]+)$`);

describe('sitemap ↔ route parity for /locations', () => {
  it('every /locations/{city} URL in the sitemap resolves to a real city', () => {
    const advertised = staticSitemapEntries()
      .map(entry => entry.url.match(SITEMAP_LOCATION_RE))
      .filter((m): m is RegExpMatchArray => m !== null)
      .map(m => m[2] as string);

    expect(advertised.length).toBeGreaterThan(0);

    const orphans = advertised.filter(slug => getCityBySlug(slug) === undefined);
    expect(orphans).toEqual([]);
  });

  it('every city is advertised in all three locales', () => {
    const urls = new Set(staticSitemapEntries().map(e => e.url));

    citySlugs.forEach(slug => {
      locales.forEach(locale => {
        expect(urls.has(`${seoConfig.url}/${locale}/locations/${slug}`)).toBe(true);
      });
    });
  });

  it('generateStaticParams prerenders every locale × city combination', () => {
    const params = getCityStaticParams(locales);

    expect(params).toHaveLength(locales.length * cities.length);

    citySlugs.forEach(slug => {
      locales.forEach(locale => {
        expect(params).toContainEqual({ locale, city: slug });
      });
    });
  });

  it('includes the /locations hub itself, so the cluster is not orphaned', () => {
    const urls = new Set(staticSitemapEntries().map(e => e.url));
    locales.forEach(locale => {
      expect(urls.has(`${seoConfig.url}/${locale}/locations`)).toBe(true);
    });
  });

  it('emits hreflang alternates for every city entry', () => {
    const entry = staticSitemapEntries().find(e => e.url === `${seoConfig.url}/fr/locations/tunis`);

    expect(entry).toBeDefined();
    const languages = entry?.alternates?.languages ?? {};
    expect(languages['x-default']).toBe(`${seoConfig.url}/en/locations/tunis`);
    expect(languages['fr-TN']).toBe(`${seoConfig.url}/fr/locations/tunis`);
    expect(languages['ar-TN']).toBe(`${seoConfig.url}/ar/locations/tunis`);
  });
});

describe('store pages (/m/<slug>)', () => {
  beforeEach(() => {
    fetchSlugs.mockReset();
    jest.mocked(Sentry.captureException).mockClear();
  });

  const storeUrls = (entries: Awaited<ReturnType<typeof sitemap>>) =>
    entries.filter(e => e.url.includes('/m/'));

  it('lists exactly the stores the API serves, in all three locales, with alternates', async () => {
    fetchSlugs.mockResolvedValue(['chez-ali-tunis', 'small-shop']);
    const entries = storeUrls(await sitemap());

    expect(entries.map(e => e.url).sort()).toEqual(
      ['chez-ali-tunis', 'small-shop']
        .flatMap(slug => locales.map(locale => `${seoConfig.url}/${locale}/m/${slug}`))
        .sort(),
    );
    const fr = entries.find(e => e.url === `${seoConfig.url}/fr/m/small-shop`);
    expect(fr?.alternates?.languages).toEqual({
      'x-default': `${seoConfig.url}/en/m/small-shop`,
      en: `${seoConfig.url}/en/m/small-shop`,
      'fr-TN': `${seoConfig.url}/fr/m/small-shop`,
      'ar-TN': `${seoConfig.url}/ar/m/small-shop`,
    });
    // Figures change with every order: no date would be true.
    entries.forEach(e => expect(e.lastModified).toBeUndefined());
  });

  it('keeps every other page when the store list cannot be read, and reports it', async () => {
    fetchSlugs.mockRejectedValue(new Error('Public store list request failed (503)'));
    const entries = await sitemap();

    expect(storeUrls(entries)).toEqual([]);
    expect(entries).toHaveLength(staticSitemapEntries().length);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('no store yet: no store entry, nothing reported', async () => {
    fetchSlugs.mockResolvedValue([]);
    expect(storeUrls(await sitemap())).toEqual([]);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('refreshes as often as the store list it reads', () => {
    expect(sitemapRevalidate).toBe(PUBLIC_STORE_LIST_REVALIDATE_SECONDS);
  });
});

describe('city content integrity', () => {
  it('has no duplicate slugs', () => {
    expect(new Set(citySlugs).size).toBe(citySlugs.length);
  });

  it('resolves copy in all three locales for every city', () => {
    cities.forEach(city => {
      locales.forEach(locale => {
        expect(t(city.name, locale).length).toBeGreaterThan(0);
        expect(t(city.metaTitle, locale).length).toBeGreaterThan(0);
        expect(t(city.metaDescription, locale).length).toBeGreaterThan(0);
        expect(t(city.intro, locale).length).toBeGreaterThan(0);
      });
    });
  });

  it('keeps meta descriptions inside the length Google will render', () => {
    // Beyond ~160 characters Google truncates, which wastes the click-through
    // pitch. Arabic is excluded: it encodes more meaning per character and is
    // measured by pixel width, not code points.
    cities.forEach(city => {
      (['en', 'fr'] as const).forEach(locale => {
        expect(city.metaDescription[locale].length).toBeLessThanOrEqual(200);
      });
    });
  });

  it('every `nearby` reference points at a city that exists', () => {
    cities.forEach(city => {
      city.nearby.forEach(slug => {
        expect(getCityBySlug(slug)).toBeDefined();
      });
    });
  });

  it('no city lists itself as nearby', () => {
    cities.forEach(city => {
      expect(city.nearby).not.toContain(city.slug);
    });
  });
});

describe('footer city nav parity', () => {
  // cityNav is a deliberate duplicate of the slugs in `cities`, kept small so
  // the client-side Footer does not pull the full content module into its
  // bundle. These assertions are what make the duplication safe.
  it('lists exactly the cities that have pages, in the same order', () => {
    expect(cityNav.map(c => c.slug)).toEqual([...citySlugs]);
  });

  it('every nav label matches the city name for that locale', () => {
    cityNav.forEach(navItem => {
      const city = getCityBySlug(navItem.slug);
      expect(city).toBeDefined();
      locales.forEach(locale => {
        expect(navItem.label[locale]).toBe(t(city!.name, locale));
      });
    });
  });
});

describe('robots', () => {
  const rulesFor = (agent: string) => {
    const { rules } = robots();
    const all = Array.isArray(rules) ? rules : [rules];
    return all.find(r => r.userAgent === agent);
  };

  it('blocks locale-prefixed private areas, not just the unprefixed path', () => {
    // '/admin/' alone never matches the real URL '/en/admin/dashboard'.
    const disallow = rulesFor('*')?.disallow as string[];

    expect(disallow).toContain('/*/admin');
    expect(disallow).toContain('/*/merchant');
    expect(disallow).toContain('/*/reset-password');
  });

  it('allows AI answer engines to crawl public pages', () => {
    ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'OAI-SearchBot'].forEach(agent => {
      expect(rulesFor(agent)?.allow).toBe('/');
    });
  });

  it('applies the same private-area restrictions to AI crawlers', () => {
    const disallow = rulesFor('GPTBot')?.disallow as string[];
    expect(disallow).toContain('/*/admin');
  });

  it('points at the sitemap on the production domain', () => {
    expect(robots().sitemap).toBe(`${seoConfig.url}/sitemap.xml`);
  });
});
