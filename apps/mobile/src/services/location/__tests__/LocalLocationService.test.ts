import { localLocationService } from '../LocalLocationService';

/**
 * The offline town search in the location picker, over the real
 * tunisian-cities.json. It now folds text with the same rules the backend
 * searches with (`foldForSearch`, @foodwaste/shared), so a spelling the
 * server forgives is forgiven here too (2026-10-18).
 */

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const names = (query: string, max = 10): string[] =>
  localLocationService.search(query, max).map(r => r.name);

beforeAll(async () => {
  await localLocationService.initialize();
});

describe('LocalLocationService.search', () => {
  it.each([
    ['msaken', 'MSAKEN (Msaken)'],
    ["m'saken", 'MSAKEN (Msaken)'],
    ['M’SAKEN', 'MSAKEN (Msaken)'],
    // an apostrophe in the stored name, none in the query
    ['mhiri', "BAB BHAR (Taieb El M'Hiri)"],
    ['el mhiri', "BAB BHAR (Taieb El M'Hiri)"],
    // spaces dropped on either side
    ['babbhar', "BAB BHAR (Taieb El M'Hiri)"],
    // Arabic, with harakat, and with taa marbuta / alef variants folded
    ['مَسَاكِن', 'MSAKEN (Msaken)'],
    ['الطيب المهيري', "BAB BHAR (Taieb El M'Hiri)"],
  ])('"%s" finds %s', (query, expected) => {
    // Msaken alone has dozens of districts, so look past the first page.
    expect(names(query, 100)).toContain(expected);
  });

  it('needs every word, in any order and not side by side', () => {
    // Folded whole, "taieb bab" is not a substring of the name: only a
    // word-by-word match finds it.
    expect(names('taieb bab', 100)).toContain("BAB BHAR (Taieb El M'Hiri)");
    expect(names('mhiri bhar', 100)).toContain("BAB BHAR (Taieb El M'Hiri)");
    expect(names('taieb zzqxw', 100)).not.toContain("BAB BHAR (Taieb El M'Hiri)");
  });

  it.each(["''", '..', "M'", 'َُ'])(
    'returns nothing for %p: under 2 searchable characters once folded',
    query => {
      expect(names(query)).toEqual([]);
    },
  );

  it.each(['a b', "M' s", 'e l'])(
    'returns nothing for %p: one-letter words alone match most towns',
    query => {
      expect(names(query, 100)).toEqual([]);
    },
  );

  it('still forgives a typo', () => {
    expect(names('msakn', 100)).toContain('MSAKEN (Msaken)');
  });

  it('puts names that start with the query first', () => {
    expect(names('msaken', 3)[0]).toMatch(/^MSAKEN/);
  });

  it.each(['', 'm', ' m '])('returns nothing for %p (under 2 characters)', query => {
    expect(names(query)).toEqual([]);
  });

  it('returns nothing for a word no town carries', () => {
    expect(names('zzqxw')).toEqual([]);
  });
});
