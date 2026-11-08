/**
 * What counts as a match for every search box, on the server and in the apps
 * (2026-10-18). One definition, so what the phone finds offline the backend
 * finds too:
 *
 * - case is ignored;
 * - accents are ignored ("cafe" = "Café", "constanta" = "Constanța"), for
 *   every precomposed Latin letter Unicode can decompose, plus the ones it
 *   cannot (ø, ł, đ, ı, ħ, ŧ);
 * - inside a word, apostrophes, hyphens and dashes, dots, underscores, spaces
 *   (including no-break spaces) and zero-width joiners are ignored
 *   ("msaken" = "M'saken" = "M’saken");
 * - Arabic harakat and tatweel are ignored, and letter variants are one
 *   letter: alef with hamza or madda, alef maqsura / yaa, taa marbuta / haa,
 *   waw with hamza, Persian kaf and yaa;
 * - Arabic-Indic and Persian digits equal ASCII digits;
 * - every word typed must appear, in any order ("pain chocolat" finds "Pain
 *   au chocolat"), and a Latin plural finds its singular ("croissants" finds
 *   "Croissant").
 *
 * Identifiers (e-mail addresses, order and transaction numbers) are not
 * natural language: callers match those literally (see `searchTokens`).
 */

import { ARABIC_DIGIT_PAIRS } from './ascii-digits';

/**
 * Characters that may sit between two letters without changing the word, as
 * the body of a regex character class: whitespace, apostrophes, hyphen and
 * dashes, dot, underscore, zero-width non-joiner and joiner, combining accents
 * (U+0300-U+036F), Arabic tatweel (U+0640) and harakat (U+064B-U+065F,
 * U+0670). The escapes become literal characters in the string, which
 * MongoDB's PCRE needs.
 *
 * Every Unicode space is listed, not left to `\s`: JavaScript's `\s` covers
 * them all, MongoDB's PCRE2 `\s` misses U+00A0, U+1680, U+2000-200A,
 * U+2028-2029, U+202F, U+205F, U+3000 and U+FEFF. Listing them is what keeps
 * the phone (JS) and the server (PCRE2) agreeing on what a gap is.
 */
export const SEARCH_GAP_CLASS_BODY =
  "\\s\u00A0\u00AD\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF'\u2019\u2018\u02BC`\u00B4.\\-\u2010-\u2015\u2212_\u0300-\u036F\u0640\u064B-\u065F\u0670";

/**
 * Most gap characters the server allows between two letters (`{0,8}`). The
 * client folds any number away; past eight in a row the two disagree, which
 * no real name reaches.
 */
export const SEARCH_MAX_GAP = 8;

/** Longest query, in folded characters, any search is built from. */
export const SEARCH_MAX_CHARS = 64;

/** Most words a query is split into; the rest are ignored. */
export const SEARCH_MAX_WORDS = 8;

/**
 * Whether `ch` could match the gap class once case is ignored. U+0345 is a
 * combining mark (so in the gap) that case-folds to Greek iota, and some
 * upper-case forms carry a combining mark (`'ẗ'.toUpperCase()` is "T̈"). A
 * character like that in a letter class, or in a query, would let a regex
 * read the same text two ways, which is what makes backtracking explode. Such
 * characters are kept out of letter classes and folded away from queries, so
 * the gap and the letters stay disjoint under case-insensitive matching.
 */
const GAP_CASELESS_RE = new RegExp(`[${SEARCH_GAP_CLASS_BODY}]`, 'iu');
export function isSearchGapCaseless(ch: string): boolean {
  return GAP_CASELESS_RE.test(ch);
}

/**
 * Latin letters Unicode does not decompose into base + accent, plus İ, which
 * exists only in upper case (its lower case is two characters), so the
 * lower-case scan below never sees it.
 */
const UNDECOMPOSABLE: Readonly<Record<string, string>> = {
  d: 'đ',
  h: 'ħ',
  i: 'ıİ',
  l: 'ł',
  o: 'ø',
  // Long s (ſ, and ẛ, long s with a dot): PCRE2 matches them with [sS]
  // case-insensitively, so the client must fold them to s as well.
  s: 'ſẛ',
  t: 'ŧ',
};

/** Arabic letter variants and the non-ASCII digits. */
const ARABIC_AND_DIGITS: Readonly<Record<string, string>> = {
  '\u0627': '\u0623\u0625\u0622\u0671', // ا: أ إ آ ٱ
  '\u064A': '\u0649\u06CC\u0626', // ي: ى ی ئ
  '\u0647': '\u0629', // ه: ة
  '\u0648': '\u0624', // و: ؤ
  '\u0643': '\u06A9', // ك: ک
  ...Object.fromEntries(
    Array.from({ length: 10 }, (_, d) => [
      String(d),
      ARABIC_DIGIT_PAIRS.filter(([, ascii]) => ascii === String(d))
        .map(([arabic]) => arabic)
        .join(''),
    ]),
  ),
};

/**
 * The ASCII letter a precomposed character is "plus accents", or null.
 *
 * Every character whose decomposition starts with an ASCII letter has only
 * combining accents (U+0300-U+036F) after it: checked over all of Unicode on
 * 2026-10-18, no exception exists, so no separate test of the marks is made.
 */
function latinBase(ch: string): string | null {
  const [base, ...marks] = Array.from(ch.normalize('NFD'));
  if (base === undefined || !/^[a-z]$/.test(base) || marks.length === 0) return null;
  return base;
}

/**
 * Every precomposed lower-case Latin letter that is an ASCII letter plus
 * accents, grouped by that letter. Generated from Unicode rather than listed,
 * so no accent is forgotten.
 */
function decomposableLatin(): Record<string, string> {
  const groups: Record<string, string> = {};
  for (const [from, to] of [
    [0x00c0, 0x024f], // Latin-1 Supplement, Extended-A, Extended-B
    [0x1e00, 0x1eff], // Latin Extended Additional (ḥ, ạ, ẓ ...)
  ] as const) {
    for (let cp = from; cp <= to; cp++) {
      const ch = String.fromCodePoint(cp);
      if (ch !== ch.toLowerCase()) continue; // upper case is added per class
      const base = latinBase(ch);
      if (base !== null) groups[base] = (groups[base] ?? '') + ch;
    }
  }
  return groups;
}

/**
 * Every way a base character may be written, lower-case, base first.
 * Characters not listed match only themselves (and their other case).
 */
export const SEARCH_LETTER_VARIANTS: Readonly<Record<string, string>> = (() => {
  const variants: Record<string, string> = {};
  const add = (base: string, forms: string) => {
    variants[base] = (variants[base] ?? base) + forms;
  };
  for (const [base, forms] of Object.entries(decomposableLatin())) add(base, forms);
  for (const [base, forms] of Object.entries(UNDECOMPOSABLE)) add(base, forms);
  for (const [base, forms] of Object.entries(ARABIC_AND_DIGITS)) add(base, forms);
  return variants;
})();

/**
 * The members of a letter class for these forms: both cases, minus any
 * character that could also match the gap (see `isSearchGapCaseless`), and
 * minus upper-case forms that are not a single character.
 */
export function searchLetterClassMembers(forms: string): string[] {
  const members = new Set<string>();
  for (const ch of Array.from(forms)) {
    for (const form of [ch, ch.toUpperCase()]) {
      if (Array.from(form).length === 1 && !isSearchGapCaseless(form)) members.add(form);
    }
  }
  return [...members];
}

const FOLD = new Map<string, string>(
  Object.entries(SEARCH_LETTER_VARIANTS).flatMap(([base, forms]) =>
    Array.from(forms).map(form => [form, base] as const),
  ),
);

/**
 * Text reduced to the base letters and digits a search compares, lower-cased,
 * with nothing between words. Two strings mean the same thing to search when
 * their folds are equal.
 *
 * Character by character (precomposed): ignorable characters are dropped,
 * known variants become their base, a Latin letter with accents becomes the
 * plain letter; anything else (a Hangul syllable, kana with a voicing mark)
 * is kept whole, exactly as written, so the server's literal match on it
 * still finds the same character stored precomposed.
 *
 * @example foldForSearch("M'saken") === foldForSearch('msaken') // true
 */
export function foldForSearch(text: string): string {
  let out = '';
  for (const original of Array.from(text.normalize('NFC'))) {
    for (const ch of Array.from(original.toLowerCase())) {
      if (isSearchGapCaseless(ch)) continue;
      out += FOLD.get(ch) ?? latinBase(ch) ?? ch;
    }
  }
  return out;
}

/** A Latin plural ending ("croissants", "gâteaux") dropped, so the singular matches too. */
function withoutPlural(word: string): string {
  return word.length >= 4 && /[a-z][sx]$/.test(word) ? word.slice(0, -1) : word;
}

/** One word of a query: as typed, and folded for forgiving matching. */
export interface SearchToken {
  /** As typed (separators removed): for identifier fields matched literally. */
  raw: string;
  /** Folded, plural dropped: for natural-language fields. Empty if punctuation only. */
  folded: string;
}

/**
 * What separates two words: whitespace, sentence punctuation (, ; : ! ? and
 * the Arabic ، ؛ ؟), brackets and quotes, slashes, & | + * = < >, ellipsis and
 * control characters (a NUL would make MongoDB reject the regex). Kept inside
 * a word, because identifiers need them: . _ - @ # ' and the other gap
 * characters. "pain, chocolat" is two words; "john_doe@x.com" stays one.
 */
const WORD_SEPARATOR = new RegExp(
  // Written as regex escapes (\\uXXXX) so no invisible character sits in source.
  '[\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF' +
    '\\u0000-\\u001F\\u007F,;:!?\\u00A1\\u00BF"\\u201C\\u201D\\u201E\\u00AB\\u00BB\\u2039\\u203A' +
    '()\\[\\]{}/\\\\&|+*=<>~^\\u2026\\u060C\\u061B\\u061F]+',
  'u',
);

/** Longest raw word kept for a literal match; escaping at most doubles it. */
const MAX_RAW_LENGTH = 120;

/**
 * The words of a query that must each appear in what is searched: split on
 * WORD_SEPARATOR, duplicates removed, capped at SEARCH_MAX_WORDS words and
 * SEARCH_MAX_CHARS folded characters in all (an over-long word is shortened,
 * never dropped). Words with nothing searchable (only . - ' and the like) are
 * left out whenever the query has a real word; a query of nothing else keeps
 * them, so a search for "-" still means a hyphen.
 */
export function searchTokens(query: string): SearchToken[] {
  const all: SearchToken[] = [];
  for (const piece of query.split(WORD_SEPARATOR)) {
    const raw = piece.slice(0, MAX_RAW_LENGTH);
    if (raw === '' || all.some(t => t.raw.toLowerCase() === raw.toLowerCase())) continue;
    all.push({ raw, folded: withoutPlural(foldForSearch(raw)) });
  }
  const real = all.filter(t => t.folded !== '');
  const candidates = real.length > 0 ? real : all;

  const tokens: SearchToken[] = [];
  let chars = 0;
  for (const token of candidates) {
    if (tokens.length === SEARCH_MAX_WORDS || chars >= SEARCH_MAX_CHARS) break;
    const folded = token.folded.slice(0, SEARCH_MAX_CHARS - chars);
    tokens.push({ raw: token.raw, folded });
    chars += Math.max(folded.length, 1);
  }
  return tokens;
}

/** The folded words of a query, without the punctuation-only ones. */
export function searchWords(query: string): string[] {
  return [...new Set(searchTokens(query).map(t => t.folded))].filter(w => w !== '');
}

/**
 * Whether `text` matches `query`: every folded word of the query appears in
 * the folded text. An empty (or punctuation-only) query matches everything,
 * as an empty search box shows the whole list; null and undefined text never
 * match a real query.
 */
export function matchesSearch(text: string | null | undefined, query: string): boolean {
  if (text === null || text === undefined) return searchWords(query).length === 0;
  return matchesSearchFields([text], query);
}

/**
 * A value to filter on. A string is natural language, matched forgivingly;
 * `{ literal }` is an identifier (e-mail, order or transaction number), matched as
 * typed, case aside, exactly as the backend's `SearchField` literal option.
 */
export type SearchValue = string | null | undefined | { literal: string | null | undefined };

/**
 * Like `matchesSearch` over several values: every word must appear in at
 * least one of them. Values are compared separately, so a word never matches
 * across two of them ("doejohn" does not match "Doe" + "john@…").
 */
export function matchesSearchFields(fields: ReadonlyArray<SearchValue>, query: string): boolean {
  const tokens = searchTokens(query);
  if (tokens.length === 0) return true;

  const natural: string[] = [];
  const literal: string[] = [];
  for (const field of fields) {
    if (typeof field === 'string') {
      if (field !== '') natural.push(foldForSearch(field));
    } else if (field && typeof field.literal === 'string' && field.literal !== '') {
      literal.push(field.literal.toLowerCase());
    }
  }

  // Nothing searchable typed (only punctuation): the literal text, in any
  // field, as the server's fallback does.
  if (tokens.every(t => t.folded === '')) {
    const raw = query.trim().toLowerCase();
    return [...fields].some(field => {
      const value = typeof field === 'string' ? field : field?.literal;
      return typeof value === 'string' && value.toLowerCase().includes(raw);
    });
  }

  return tokens.every(({ raw, folded }) => {
    const rawLower = raw.toLowerCase();
    return (
      natural.some(text => text.includes(folded)) || literal.some(text => text.includes(rawLower))
    );
  });
}
