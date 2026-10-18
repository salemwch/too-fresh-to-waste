import { RegexSecurityUtil, type SearchField } from './regex-security.util';

/**
 * The search every free-text search box uses (2026-10-18). Rules live in
 * @foodwaste/shared search-text; this pins how the backend turns them into
 * MongoDB conditions, compiled here with the same pattern and `i` option.
 */

const util = new RegexSecurityUtil();

/** Whether a record satisfies every word condition. */
function finds(query: string, fields: readonly SearchField[], record: Record<string, string>) {
  const words = util.buildWordsSearch(query, fields);
  return (
    words.length > 0 &&
    words.every(word =>
      word.$or.some(condition => {
        const [path, { $regex, $options }] = Object.entries(condition)[0]!;
        return new RegExp($regex, $options).test(record[path] ?? '');
      }),
    )
  );
}

const one = (query: string, text: string) => finds(query, ['text'], { text });

describe('buildWordsSearch — natural-language fields', () => {
  it.each([
    // apostrophes either way round, straight or curly
    ['msaken', "M'saken"],
    ['msaken', 'M’saken'],
    ["m'saken", 'Msaken'],
    ['MSA', 'Msaken'],
    // accents, precomposed or decomposed, including generated ones
    ['cafe', 'Café'],
    ['CAFE', 'CAFÉ'],
    ['café', 'Cafe'],
    ['cafe', 'Café'],
    ['constanta', 'Constanța'],
    ['hammamet', 'Ḥammamet'],
    ['istanbul', 'İstanbul'],
    // separators inside a word, including no-break space and dashes
    ['sidibou', 'Sidi Bou Saïd'],
    ['sidibou', 'Sidi – Bou'],
    ['hammamsousse', 'Hammam-Sousse'],
    // words in any order, words in between, plurals
    ['pain chocolat', 'Pain au chocolat'],
    ['chocolat pain', 'Pain au chocolat'],
    ['croissants', 'Croissant'],
    ['gateaux', 'Gâteau'],
    // Arabic: harakat, letter variants, digits
    ['مساكن', 'مَسَاكِن'],
    ['احمد', 'أحمد'],
    ['مكتبه', 'مكتبة'],
    ['مستشفى', 'مستشفي'],
    ['2026', '٢٠٢٦'],
    // scripts the tables do not cover still match themselves
    ['한국', '한국 식당'],
  ])('"%s" finds "%s"', (query, text) => {
    expect(one(query, text)).toBe(true);
  });

  it.each([
    ['msaken', 'Masaken'],
    ['pizza', 'Café Sahloul'],
    ['pain chocolat', 'Pain aux raisins'],
    ['مساكن', 'سوسة'],
    ['.*', 'anything'],
    ['(.*)+', 'anything'],
  ])('"%s" does not find "%s"', (query, text) => {
    expect(one(query, text)).toBe(false);
  });

  it('each word may be in a different field', () => {
    const fields = ['firstName', 'lastName'];
    expect(finds('ahmed salah', fields, { firstName: 'Ahmed', lastName: 'Ben Salah' })).toBe(true);
    expect(finds('ahmed salah', fields, { firstName: 'Ahmed', lastName: 'Trabelsi' })).toBe(false);
  });
});

describe('buildWordsSearch — identifier fields match as typed', () => {
  const EMAIL: SearchField[] = ['firstName', { path: 'email', literal: true }];

  it('an e-mail finds itself, and not a look-alike account', () => {
    expect(finds('john_doe@x.com', EMAIL, { email: 'john_doe@x.com' })).toBe(true);
    expect(finds('john_doe@x.com', EMAIL, { email: 'john.doe@x.com' })).toBe(false);
    expect(finds('john_doe@x.com', EMAIL, { email: 'johndoe@x.com' })).toBe(false);
  });

  it('an order number keeps its hyphens', () => {
    const ORDER: SearchField[] = [{ path: 'orderNumber', literal: true }];
    expect(finds('ORD-1-23', ORDER, { orderNumber: 'ORD-1-23' })).toBe(true);
    expect(finds('ORD-1-23', ORDER, { orderNumber: 'ORD-12-3' })).toBe(false);
  });
});

describe('buildWordsSearch — empty, punctuation and limits', () => {
  it.each(['', '   '])('returns no condition for %p', query => {
    expect(util.buildWordsSearch(query, ['text'])).toEqual([]);
  });

  it('a punctuation-only query keeps its literal meaning instead of matching everything', () => {
    expect(one('.', 'a.b')).toBe(true);
    expect(one('.', 'no dot here')).toBe(false);
  });

  it('ignores words past the eighth', () => {
    const query = 'a1 b2 c3 d4 e5 f6 g7 h8 zz9';
    expect(util.buildWordsSearch(query, ['text'])).toHaveLength(8);
  });

  it('emits literal characters, never \\u escapes MongoDB cannot read', () => {
    const regexes = util
      .buildWordsSearch('مساكن café', ['text'])
      .map(w => Object.values(w.$or[0]!)[0]!.$regex);
    for (const regex of regexes) {
      expect(regex).not.toMatch(/\\u[0-9a-f]{4}/i);
    }
  });
});

describe('buildWordsSearch — no catastrophic backtracking', () => {
  /*
   * The cases the review found exponential before the gap class was made
   * disjoint from every letter under case-insensitive matching: a combining
   * mark that case-folds to iota, and upper-case forms carrying a mark
   * ("ẗ" -> "T̈"). Each ran for seconds to minutes at these sizes.
   */
  it.each([
    [`${'ι'.repeat(14)}x`, 'ͅ'.repeat(56)],
    [`${'t'.repeat(20)}z`, '̈'.repeat(60)],
    ['a'.repeat(60), `${'a'.repeat(59)}${"'".repeat(5000)}`],
  ])('query %#: finishes fast', (query, text) => {
    const started = Date.now();
    one(query, text);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('addWordsSearch', () => {
  it('appends to an existing $and, so several calls all apply', () => {
    // The admin user list calls it for the search, then the city, then the country.
    const filter: Record<string, unknown> = {};
    util.addWordsSearch(filter, 'ahmed', ['firstName']);
    util.addWordsSearch(filter, 'msaken', ['address.city']);

    const and = filter['$and'] as Array<{ $or: Array<Record<string, unknown>> }>;
    expect(and).toHaveLength(2);
    expect(Object.keys(and[0]!.$or[0]!)).toEqual(['firstName']);
    expect(Object.keys(and[1]!.$or[0]!)).toEqual(['address.city']);
  });

  it('never touches the filter $or, which other filters use', () => {
    const moderatorScope = [{ assignedToModerator: 'me' }, { assignedToModerator: null }];
    const filter: Record<string, unknown> = { $or: moderatorScope };
    util.addWordsSearch(filter, 'spam', ['description']);

    expect(filter['$or']).toBe(moderatorScope);
    expect(filter['$and']).toHaveLength(1);
  });

  it('adds nothing for an empty query', () => {
    const filter: Record<string, unknown> = { status: 'active' };
    util.addWordsSearch(filter, '   ', ['name']);
    expect(filter).toEqual({ status: 'active' });
  });
});
