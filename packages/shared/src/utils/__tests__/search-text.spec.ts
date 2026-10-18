import {
  foldForSearch,
  isSearchGapCaseless,
  matchesSearch,
  matchesSearchFields,
  searchLetterClassMembers,
  searchTokens,
  searchWords,
  SEARCH_LETTER_VARIANTS,
  SEARCH_MAX_WORDS,
} from '../search-text';

/**
 * The one definition of a search match that the backend's regex builder, the
 * mobile offline town search and the web list filters all build on. A change
 * here changes every search box, so each rule is pinned by example.
 */
describe('foldForSearch', () => {
  it.each([
    ["M'saken", 'msaken'],
    ['M’SAKEN', 'msaken'],
    ['Sidi Bou-Saïd', 'sidibousaid'],
    ['Sidi – Bou', 'sidibou'], // no-break space, en dash
    ['Café crème', 'cafecreme'],
    ['Café', 'cafe'], // decomposed accent
    ['Constanța Hőgyes Ḥammām', 'constantahogyeshammam'], // generated from Unicode
    ['Øresund Łódź', 'oresundlodz'], // accents Unicode does not decompose
    ['İstanbul', 'istanbul'],
    ['  École  ', 'ecole'],
    ['مَسَاكِن', 'مساكن'], // harakat
    ['أحمد', 'احمد'], // alef with hamza
    ['مكتبة', 'مكتبه'], // taa marbuta
    ['مستشفى', 'مستشفي'], // alef maqsura
    ['ـمـسـاكـن', 'مساكن'], // tatweel
    ['٢٠٢٦', '2026'], // Arabic-Indic digits
    ['۲۰۲۶', '2026'], // Persian digits
    ['한국', '한국'], // no rule: kept whole, as written
  ])('%p folds to %p', (input, folded) => {
    expect(foldForSearch(input)).toBe(folded);
  });

  it('keeps characters it has no rule for', () => {
    expect(foldForSearch('a+b@c')).toBe('a+b@c');
  });

  it('folds punctuation-only text to nothing', () => {
    expect(foldForSearch(" ' - . _ – ")).toBe('');
  });

  it('is idempotent', () => {
    for (const text of ["M'saken", 'مَسَاكِن', 'Sidi Bou-Saïd', 'İstanbul']) {
      expect(foldForSearch(foldForSearch(text))).toBe(foldForSearch(text));
    }
  });
});

describe('searchTokens / searchWords', () => {
  it('splits on whitespace, folds each word and drops a Latin plural', () => {
    expect(searchWords("Pain  au chocolat's")).toEqual(['pain', 'au', 'chocolat']);
    expect(searchWords('croissants gâteaux')).toEqual(['croissant', 'gateau']);
  });

  it('keeps the word as typed for identifier fields', () => {
    expect(searchTokens('john_doe@x.com')).toEqual([
      { raw: 'john_doe@x.com', folded: 'johndoe@xcom' },
    ]);
  });

  it('leaves short words alone (no plural to drop)', () => {
    expect(searchWords('bus gas')).toEqual(['bus', 'gas']);
  });

  it('drops duplicates and punctuation-only words', () => {
    expect(searchWords("cafe CAFE ' -")).toEqual(['cafe']);
  });

  it(`caps the query at ${SEARCH_MAX_WORDS} words`, () => {
    expect(searchWords('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10')).toHaveLength(SEARCH_MAX_WORDS);
  });

  it('caps the query at 64 folded characters, shortening the last word rather than dropping it', () => {
    expect(searchWords(`${'a'.repeat(40)} ${'b'.repeat(40)}`)).toEqual([
      'a'.repeat(40),
      'b'.repeat(24),
    ]);
    // A single pasted word longer than the cap is kept, shortened: dropping it
    // left no word at all, so every row matched.
    expect(searchWords('a'.repeat(70))).toEqual(['a'.repeat(64)]);
  });

  it.each([
    ['pain, chocolat', ['pain', 'chocolat']],
    ['croissant!', ['croissant']],
    ['(croissant)', ['croissant']],
    ['boulangerie: pain', ['boulangerie', 'pain']],
    ['Ben Arous/Tunis', ['ben', 'arou', 'tuni']],
    ['pizza & pasta', ['pizza', 'pasta']],
    ['مخبز، حلويات؟', ['مخبز', 'حلويات']],
    [`a${String.fromCharCode(0)}b`, ['a', 'b']], // NUL: MongoDB rejects it in a regex
  ])('splits %p on punctuation into %j', (query, words) => {
    expect(searchWords(query)).toEqual(words);
  });

  it('keeps identifier characters inside a word', () => {
    expect(searchTokens('john_doe@x.com ORD-1-23').map(t => t.raw)).toEqual([
      'john_doe@x.com',
      'ORD-1-23',
    ]);
  });

  it('drops punctuation-only words when there is a real one, and keeps them otherwise', () => {
    expect(searchTokens('john -').map(t => t.raw)).toEqual(['john']);
    expect(searchTokens('-').map(t => t.raw)).toEqual(['-']);
  });
});

describe('matchesSearch', () => {
  it.each([
    ['Panier de M’saken', 'msaken', true],
    ['Café crème', 'CAFE CREME', true],
    ['Pain au chocolat', 'chocolat pain', true],
    ['Croissant', 'croissants', true],
    ['مخبزة الأمل', 'مخبزه', true],
    ['Café crème', 'pizza', false],
    ['Pain aux raisins', 'pain chocolat', false],
  ])('%p matches %p: %s', (text, query, expected) => {
    expect(matchesSearch(text, query)).toBe(expected);
  });

  it.each(['', '   '])('an empty search (%p) shows everything', query => {
    expect(matchesSearch('anything', query)).toBe(true);
    expect(matchesSearch(null, query)).toBe(true);
  });

  it('a punctuation-only search keeps its literal meaning, as on the server', () => {
    expect(matchesSearch('a-b', '-')).toBe(true);
    expect(matchesSearch('abc', '-')).toBe(false);
    // Missing values are skipped, natural and literal alike.
    expect(matchesSearchFields([null, undefined, { literal: 'ORD-1' }], '-')).toBe(true);
    expect(matchesSearchFields([null, { literal: null }], '-')).toBe(false);
  });

  it('only a letter decomposing into an ASCII letter plus accents is folded to that letter', () => {
    // ß has no decomposition into an ASCII letter plus accents: kept whole.
    expect(foldForSearch('ß')).toBe('ß');
    // A plain ASCII letter has nothing to fold.
    expect(foldForSearch('k')).toBe('k');
  });

  it('missing text never matches a real query', () => {
    expect(matchesSearch(null, 'msaken')).toBe(false);
    expect(matchesSearch(undefined, 'msaken')).toBe(false);
  });
});

describe('matchesSearchFields', () => {
  it('each word may be in a different field', () => {
    expect(matchesSearchFields(['John', 'Doe', 'jd@x.com'], 'doe john')).toBe(true);
  });

  it('never matches a word across two fields', () => {
    // Folded together, "Doe" + "john@x.com" would read "doejohn...".
    expect(matchesSearchFields(['Doe', 'john@x.com'], 'doejohn')).toBe(false);
  });

  it('skips missing fields', () => {
    expect(matchesSearchFields([null, undefined, 'Msaken'], 'msaken')).toBe(true);
    expect(matchesSearchFields([null, { literal: undefined }], 'msaken')).toBe(false);
  });

  it('matches identifier values as typed, case aside', () => {
    const driver = ['John', 'Doe', { literal: 'john_doe@x.com' }, { literal: 'ORD-1-23' }];
    expect(matchesSearchFields(driver, 'JOHN_DOE@x.com')).toBe(true);
    expect(matchesSearchFields(driver, 'john.doe@x.com')).toBe(false);
    expect(matchesSearchFields(driver, 'ORD-1-23')).toBe(true);
    expect(matchesSearchFields(driver, 'ORD-12-3')).toBe(false);
    // natural words and identifiers mix freely
    expect(matchesSearchFields(driver, 'doe ORD-1')).toBe(true);
  });
});

describe('the gap and the letters are disjoint, even ignoring case', () => {
  /*
   * The property the backend regex relies on for being free of catastrophic
   * backtracking: no letter class member, and no character a query can fold
   * to, can also match the gap class case-insensitively. The review found two
   * breaks of it (U+0345 folds to iota; "ẗ".toUpperCase() carries U+0308).
   */
  it('no letter class member can match the gap', () => {
    for (const forms of Object.values(SEARCH_LETTER_VARIANTS)) {
      for (const member of searchLetterClassMembers(forms)) {
        expect(isSearchGapCaseless(member)).toBe(false);
      }
    }
  });

  it('no character from U+0000 to U+FFFF folds to something that can match the gap', () => {
    const overlaps: string[] = [];
    for (let cp = 0; cp <= 0xffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue; // lone surrogates
      for (const ch of Array.from(foldForSearch(String.fromCodePoint(cp)))) {
        if (isSearchGapCaseless(ch)) overlaps.push(cp.toString(16));
      }
    }
    expect(overlaps).toEqual([]);
  });

  it('upper-case forms that are two characters stay out of letter classes', () => {
    // 'ẗ'.toUpperCase() is 'T' + U+0308.
    const members = searchLetterClassMembers('tẗ');
    expect(members).not.toContain('̈');
    expect(members.every(m => Array.from(m).length === 1)).toBe(true);
  });

  it('every variant folds to its own base letter', () => {
    for (const [base, forms] of Object.entries(SEARCH_LETTER_VARIANTS)) {
      for (const form of Array.from(forms)) expect(foldForSearch(form)).toBe(base);
    }
  });
});
