import { localeOfPath } from '../request-locale';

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
