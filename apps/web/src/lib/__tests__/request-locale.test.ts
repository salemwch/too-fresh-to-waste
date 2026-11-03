import { localeOfPath, negotiateLocale } from '../request-locale';

describe('negotiateLocale', () => {
  it('prefers the saved choice', () => {
    expect(negotiateLocale('ar', 'fr-FR,fr;q=0.9')).toBe('ar');
  });

  it('ignores a cookie that is not one of ours', () => {
    expect(negotiateLocale('de', 'fr-FR,fr;q=0.9')).toBe('fr');
  });

  it('takes the browser language the site has, region ignored', () => {
    expect(negotiateLocale(undefined, 'de-DE,ar-TN;q=0.8,fr;q=0.5')).toBe('ar');
    expect(negotiateLocale(null, 'FR-tn')).toBe('fr');
  });

  it('orders by q-value, not by position (RFC 9110 §12.5.4)', () => {
    expect(negotiateLocale(undefined, 'fr;q=0.5,ar;q=0.9')).toBe('ar');
    expect(negotiateLocale(undefined, 'de, fr;q=0.4, ar-TN;q=0.6')).toBe('ar');
    // No q means 1.
    expect(negotiateLocale(undefined, 'ar;q=0.9,fr')).toBe('fr');
    // Equal weights keep the order the browser sent.
    expect(negotiateLocale(undefined, 'fr;q=0.8,ar;q=0.8')).toBe('fr');
  });

  it('refuses a language with q=0', () => {
    expect(negotiateLocale(undefined, 'fr;q=0,ar;q=0.1')).toBe('ar');
    expect(negotiateLocale(undefined, 'fr;q=0.000')).toBe('en');
  });

  it('ignores the wildcard and entries with a malformed q', () => {
    expect(negotiateLocale(undefined, '*,ar;q=0.2')).toBe('ar');
    expect(negotiateLocale(undefined, 'fr;q=abc,ar;q=0.3')).toBe('ar');
    expect(negotiateLocale(undefined, 'fr;q=1.5,ar;q=0.3')).toBe('ar');
  });

  it('falls back to English with nothing usable', () => {
    expect(negotiateLocale(undefined, undefined)).toBe('en');
    expect(negotiateLocale('', '')).toBe('en');
    expect(negotiateLocale(undefined, 'de,es;q=0.5')).toBe('en');
  });
});

describe('localeOfPath', () => {
  it.each([
    ['/fr/login', 'fr'],
    ['/ar', 'ar'],
    ['/en/', 'en'],
  ])('%s -> %s', (path, locale) => {
    expect(localeOfPath(path)).toBe(locale);
  });

  it.each(['/', '/wp-login.php', '/frx/login', '', null])('%p -> null', path => {
    expect(localeOfPath(path)).toBeNull();
  });
});
