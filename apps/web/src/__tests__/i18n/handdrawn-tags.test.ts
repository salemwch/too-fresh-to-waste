/**
 * The hand-drawn marks are placed by rich-text tags in the copy
 * (DESIGN.md §13.14 Placement): `<circled>`, `<underlined>`, `<highlighted>`.
 *
 * A tag dropped or misspelt in one locale fails silently. `t.rich` renders
 * the words, the mark is simply not there, and nothing in the build or the
 * type-check notices. So each message is run through next-intl's own
 * translator, with the same tag names the components handle, in every locale.
 */
import { createTranslator } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

/** Every marked message on the homepage, and the marks it must carry, in order. */
const MARKED = [
  ['hero.headline', ['circled']],
  ['audienceSplit.title', ['underlined']],
  ['section2.title', ['highlighted', 'underlined']],
  ['section4.title', ['circled']],
] as const;

const TAGS = ['circled', 'underlined', 'highlighted'] as const;

/**
 * Renders each tag as `[tag:words]`, so the result shows which words were
 * marked, by what, in what order - exactly what the components receive.
 */
const asMarkers = Object.fromEntries(
  TAGS.map(tag => [tag, (chunks: unknown) => `[${tag}:${String(chunks)}]`]),
) as Record<(typeof TAGS)[number], (chunks: unknown) => string>;

const flatten = (node: unknown): string =>
  Array.isArray(node) ? node.map(flatten).join('') : String(node ?? '');

describe.each(LOCALES)('hand-drawn tags - %s', (locale, messages) => {
  const t = createTranslator({ locale, messages });

  it.each(MARKED)('%s marks the words it should, and only those', (key, expected) => {
    const rendered = flatten(t.rich(key, asMarkers));
    const marks = [...rendered.matchAll(/\[(\w+):([^\]]*)\]/g)];

    expect(marks.map(([, tag]) => tag)).toEqual(expected);
    for (const [, , words] of marks) {
      // A mark around nothing, or around a space, draws a loop round air.
      expect(words?.trim().length).toBeGreaterThan(0);
      expect(words).toBe(words?.trim());
    }
    // No tag survived unparsed, so nothing leaks onto the page as markup.
    expect(rendered).not.toMatch(/[<>]/);
  });

  it.each(MARKED)('%s reads as the plain sentence once the marks are removed', key => {
    const plain = flatten(
      t.rich(key, Object.fromEntries(TAGS.map(tag => [tag, (c: unknown) => String(c)]))),
    );

    expect(plain).not.toMatch(/[<>[\]]/);
    expect(plain.length).toBeGreaterThan(0);
  });

  it('circles single words only', () => {
    // The loop is drawn for one word. Two words in it stretch it into a
    // capsule and, wrapped across a line, break it in half.
    for (const [key] of MARKED) {
      const rendered = flatten(t.rich(key, asMarkers));
      for (const [, words] of rendered.matchAll(/\[circled:([^\]]*)\]/g)) {
        expect(words).not.toMatch(/\s/);
      }
    }
  });

  it('uses the pink highlighter at most once on the page', () => {
    // DESIGN.md §2.2: the highlighter is a tint, once per page, never a theme.
    const total = MARKED.reduce(
      (n, [key]) => n + (flatten(t.rich(key, asMarkers)).match(/\[highlighted:/g)?.length ?? 0),
      0,
    );

    expect(total).toBeLessThanOrEqual(1);
  });

  it('has the copy for both handwritten notes', () => {
    // Read from the messages, not through t(): a missing key comes back from
    // the translator as the key itself, which is a non-empty string.
    const m = messages as { hero: { trust: { note?: string } }; section5: { ctaNote?: string } };
    expect(m.hero.trust.note?.trim()).toBeTruthy();
    expect(m.section5.ctaNote?.trim()).toBeTruthy();
  });
});

describe('Arabic numeral agreement', () => {
  it('keeps the masculine numeral before the feminine خطوات', () => {
    // خطوة is feminine, so 3-10 take the masculine form: ثلاث خطوات, never
    // ثلاثة خطوات. Pinned because the circle draws the eye straight to it.
    const t = createTranslator({ locale: 'ar', messages: ar });
    const rendered = flatten(t.rich('section4.title', asMarkers));

    expect(rendered).toMatch(/^\[circled:ثلاث\] خطوات/);
  });
});

/**
 * Every marked message anywhere in the copy, found rather than listed: a new
 * page that tags a heading is covered the moment its en string carries a tag,
 * with nothing to remember to add here.
 */
describe('every marked message, wherever it is', () => {
  const leaves = (value: unknown, prefix = ''): [string, string][] =>
    typeof value === 'string'
      ? [[prefix, value]]
      : typeof value === 'object' && value !== null
        ? Object.entries(value).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k))
        : [];

  // A fresh regex per call: a shared /g regex carries lastIndex from one
  // string to the next, and .test() would then skip marked keys at random.
  const markTags = () => /<(circled|underlined|highlighted)>/g;
  const tagsOf = (text: string): string[] =>
    [...text.matchAll(markTags())].map(([, tag]) => tag ?? '');

  const lookup = (messages: unknown, key: string): string =>
    String(key.split('.').reduce<unknown>((m, k) => (m as Record<string, unknown>)?.[k], messages));

  // Tagged in ANY locale, not only en: a key whose en string lost its tag
  // while fr and ar kept theirs must still be swept, and then fail parity.
  const markedKeys = [
    ...new Set(
      [en, fr, ar].flatMap(messages =>
        leaves(messages)
          .filter(([, text]) => tagsOf(text).length > 0)
          .map(([key]) => key),
      ),
    ),
  ];
  const marked: [string, string][] = markedKeys.map(key => [key, lookup(en, key)]);

  it('finds the homepage marks, so the sweep is looking in the right place', () => {
    for (const [key] of MARKED) expect(markedKeys).toContain(key);
  });

  it.each(marked)('%s carries the same marks, in the same order, in every locale', (key, text) => {
    const expected = tagsOf(text);
    for (const [locale, messages] of [
      ['fr', fr],
      ['ar', ar],
    ] as const) {
      expect([locale, tagsOf(lookup(messages, key))]).toEqual([locale, expected]);
    }
  });

  it.each(markedKeys)('%s renders through the translator in every locale, cleanly', key => {
    for (const [locale, messages] of LOCALES) {
      // A malformed tag (<circled>…</circle>) is not a parity failure: the
      // opening tags still match. It surfaces here, as a formatting error and
      // the message key printed in place of the heading.
      const errors: unknown[] = [];
      // The key is found by the sweep at runtime, so it cannot be one of the
      // literal key types next-intl infers from the JSON. Widening the
      // translator is safe here: an unknown key would surface as an onError
      // entry, which the first assertion below rejects.
      const t = createTranslator({
        locale,
        messages,
        onError: error => errors.push(error),
      }) as unknown as { rich: (key: string, values: typeof asMarkers) => unknown };
      const rendered = flatten(t.rich(key, asMarkers));
      const marks = [...rendered.matchAll(/\[(\w+):([^\]]*)\]/g)];

      expect([locale, errors]).toEqual([locale, []]);
      expect([locale, marks.length]).toEqual([locale, tagsOf(lookup(messages, key)).length]);
      expect([locale, rendered]).not.toEqual([locale, expect.stringMatching(/[<>]/)]);
      for (const [, tag, words = ''] of marks) {
        expect([locale, words]).toEqual([locale, words.trim()]);
        expect([locale, words.length > 0]).toEqual([locale, true]);
        // A loop is drawn round one word; two stretch it into a capsule.
        if (tag === 'circled') expect([locale, /\s/.test(words)]).toEqual([locale, false]);
      }
    }
  });

  it('uses the pink highlighter at most once per page namespace', () => {
    // A page reads its copy from its own namespace, so more than one
    // <highlighted> under one namespace is more than one on that page.
    const perNamespace = new Map<string, number>();
    for (const [key, text] of marked) {
      const count = text.match(/<highlighted>/g)?.length ?? 0;
      if (count === 0) continue;
      const namespace = key.split('.')[0] ?? key;
      perNamespace.set(namespace, (perNamespace.get(namespace) ?? 0) + count);
    }
    for (const [namespace, count] of perNamespace) {
      expect([namespace, count]).toEqual([namespace, 1]);
    }
  });
});
