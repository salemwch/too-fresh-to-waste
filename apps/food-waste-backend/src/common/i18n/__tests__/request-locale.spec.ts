/**
 * Accept-Language parsing, shared by API error messages and email language.
 *
 * A browser's own header (several tags with weights) reaches the backend on
 * some paths, so weights and exact subtags matter: storing the wrong language
 * means every later email is written in it.
 */
import { resolveRequestLocale, supportedLocaleFromHeader } from '../request-locale';

describe('supportedLocaleFromHeader', () => {
  it.each([
    ['fr', 'fr'],
    ['ar', 'ar'],
    ['fr-TN', 'fr'],
    ['ar-TN,ar;q=0.9', 'ar'],
    ['EN-gb', 'en'],
    ['de-DE,fr;q=0.8,en;q=0.5', 'fr'],
    ['en;q=0.4,fr;q=0.9', 'fr'],
    ['fr;q=0, en', 'en'],
    ['ar;q=0.5,fr;q=0.5', 'ar'],
    [['de', 'fr'], 'fr'],
  ])('%p prefers %s', (header, expected) => {
    expect(supportedLocaleFromHeader(header)).toBe(expected);
  });

  it.each([
    ['nothing', undefined],
    ['an empty header', ''],
    ['only unsupported languages', 'de-DE,es;q=0.8'],
    ['a wildcard', '*'],
    ['a look-alike tag', 'arn'],
    ['a refused language', 'fr;q=0'],
    ['an unparseable weight', 'fr;q=abc'],
  ])('is undefined for %s', (_label, header) => {
    expect(supportedLocaleFromHeader(header)).toBeUndefined();
  });

  it('answers English when no supported language is named', () => {
    expect(resolveRequestLocale('de-DE')).toBe('en');
    expect(resolveRequestLocale(undefined)).toBe('en');
  });
});
