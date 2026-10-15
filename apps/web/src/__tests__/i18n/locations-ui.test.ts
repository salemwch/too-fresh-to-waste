/**
 * The city pages' own chrome - headings, breadcrumb, links - and the
 * neighbourhood names. Both used to be English in every locale: an Arabic
 * reader got "Why food waste matters in تونس" and "La Marsa" in Latin script.
 *
 * `CITY_PAGE_COPY` is typed `satisfies Record<Locale, CityPageCopy>`, so a
 * missing key does not compile. What the type cannot see is a key filled in
 * with the English string, or a template that drops the city - that is what
 * these assert.
 */
import { locales } from '@/i18n/config';
import { CITY_PAGE_COPY, cities, t } from '@/content/locations';

const ARABIC = /[؀-ۿ]/;
const ARABIC_ONLY_DIGITS_ALLOWED = /^[؀-ۿ\s\d]+$/;

const keysOf = Object.keys(CITY_PAGE_COPY.en) as (keyof typeof CITY_PAGE_COPY.en)[];
const render = (locale: (typeof locales)[number], key: (typeof keysOf)[number], city: string) => {
  const value = CITY_PAGE_COPY[locale][key];
  return typeof value === 'function' ? value(city) : value;
};

describe('city page chrome', () => {
  it.each(locales)('%s provides every string, none of them empty', locale => {
    for (const key of keysOf) {
      expect([key, render(locale, key, 'X').trim().length > 0]).toEqual([key, true]);
    }
  });

  it.each(['fr', 'ar'] as const)('%s is translated, not the English left in place', locale => {
    for (const key of keysOf) {
      // The eyebrow starts with the brand name in every locale; the rest of it
      // (the country) is still checked through the full-string comparison.
      expect([key, render(locale, key, 'X')]).not.toEqual([key, render('en', key, 'X')]);
    }
  });

  it('Arabic chrome is written in Arabic', () => {
    for (const key of keysOf) {
      expect([key, ARABIC.test(render('ar', key, 'تونس'))]).toEqual([key, true]);
    }
  });

  describe.each(cities.map(city => [city.slug, city] as const))('%s', (_slug, city) => {
    it.each(locales)('every heading that names the city names it in %s', locale => {
      const name = t(city.name, locale);
      for (const key of ['whyHeading', 'areasHeading', 'faqHeading'] as const) {
        expect([key, CITY_PAGE_COPY[locale][key](name)]).toEqual([
          key,
          expect.stringContaining(name),
        ]);
      }
    });

    it('names every neighbourhood in all three locales, in Arabic script for Arabic', () => {
      expect(city.neighborhoods.length).toBeGreaterThan(0);
      for (const area of city.neighborhoods) {
        for (const locale of locales) expect(t(area, locale).trim().length).toBeGreaterThan(0);
        expect([area.en, ARABIC_ONLY_DIGITS_ALLOWED.test(t(area, 'ar'))]).toEqual([area.en, true]);
      }
    });

    it('lists each neighbourhood once', () => {
      const names = city.neighborhoods.map(area => area.en);
      expect(new Set(names).size).toBe(names.length);
    });
  });
});
