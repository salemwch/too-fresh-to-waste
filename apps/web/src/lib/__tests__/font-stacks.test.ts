/**
 * @jest-environment node
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { buildFontStacks } from '../font-stacks';

// next/font's style.fontFamily: web face first, its size-matched fallback after.
const FAMILIES = {
  quicksand: "'Quicksand', 'Quicksand Fallback'",
  comfortaa: "'Comfortaa', 'Comfortaa Fallback'",
  notoArabic: "'Noto Sans Arabic', 'Noto Sans Arabic Fallback'",
  caveat: "'Caveat', 'Caveat Fallback'",
  arefRuqaa: "'Aref Ruqaa', 'Aref Ruqaa Fallback'",
};

const parts = (stack: string) => stack.split(',').map(s => s.trim());

describe('buildFontStacks', () => {
  it('LTR: Latin face, then Noto, then both fallbacks, then the generics', () => {
    const stacks = buildFontStacks(FAMILIES, 'ltr');
    expect(parts(stacks['--font-sans-stack'])).toEqual([
      "'Quicksand'",
      "'Noto Sans Arabic'",
      "'Quicksand Fallback'",
      "'Noto Sans Arabic Fallback'",
      'system-ui',
      'sans-serif',
    ]);
    expect(parts(stacks['--font-heading-stack'])).toEqual([
      "'Comfortaa'",
      "'Noto Sans Arabic'",
      "'Comfortaa Fallback'",
      "'Noto Sans Arabic Fallback'",
      'system-ui',
      'sans-serif',
    ]);
  });

  it('RTL: Noto first, so digits, punctuation and quotes come from the Arabic face', () => {
    const stacks = buildFontStacks(FAMILIES, 'rtl');
    expect(parts(stacks['--font-sans-stack'])).toEqual([
      "'Noto Sans Arabic'",
      "'Quicksand'",
      "'Noto Sans Arabic Fallback'",
      "'Quicksand Fallback'",
      'system-ui',
      'sans-serif',
    ]);
    expect(parts(stacks['--font-heading-stack'])[0]).toBe("'Noto Sans Arabic'");
  });

  it.each(['ltr', 'rtl'] as const)(
    '%s: no fallback face or generic comes before a web face (they carry Arabic glyphs)',
    direction => {
      const stacks = buildFontStacks(FAMILIES, direction);
      for (const stack of Object.values(stacks)) {
        const list = parts(stack);
        const lastWebFace = Math.max(
          ...list.map((p, i) => (/Fallback|system-ui|serif|cursive/.test(p) ? -1 : i)),
        );
        const firstFallback = list.findIndex(p => /Fallback|system-ui|serif|cursive/.test(p));
        expect(lastWebFace).toBeLessThan(firstFallback);
      }
    },
  );

  it('the annotation keeps Caveat first in both directions, Aref Ruqaa for Arabic', () => {
    for (const direction of ['ltr', 'rtl'] as const) {
      expect(parts(buildFontStacks(FAMILIES, direction)['--font-annotation-stack'])).toEqual([
        "'Caveat'",
        "'Aref Ruqaa'",
        "'Noto Sans Arabic'",
        "'Caveat Fallback'",
        "'Aref Ruqaa Fallback'",
        "'Noto Sans Arabic Fallback'",
        'cursive',
      ]);
    }
  });

  it('a family next/font emits without a fallback face still stacks correctly', () => {
    const stacks = buildFontStacks({ ...FAMILIES, quicksand: "'Quicksand'" }, 'ltr');
    expect(parts(stacks['--font-sans-stack']).slice(0, 3)).toEqual([
      "'Quicksand'",
      "'Noto Sans Arabic'",
      "'Noto Sans Arabic Fallback'",
    ]);
  });
});

describe('every font stack goes through lib/font-stacks.ts (DESIGN.md §3.1)', () => {
  const ROOT = join(__dirname, '..', '..', '..');
  const SRC = join(ROOT, 'src');

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
      return /\.(tsx?|css)$/.test(name) ? [path] : [];
    });
  }

  /** Code only: a comment explaining the rule may name the variables. */
  const code = (file: string) =>
    readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

  const files = [...sources(SRC), join(ROOT, 'tailwind.config.ts')];
  const rel = (file: string) => relative(ROOT, file).split(sep).join('/');

  it('no code reads a next/font variable directly (each is a face plus its fallback)', () => {
    const raw = /var\(--font-(quicksand|comfortaa|noto-arabic|caveat|aref-ruqaa)\)/;
    expect(files.filter(f => raw.test(code(f))).map(rel)).toEqual([]);
  });

  it('no code reads --font-heading or --font-body, which nothing defines', () => {
    const undefinedVar = /var\(--font-(heading|body)\)/;
    expect(files.filter(f => undefinedVar.test(code(f))).map(rel)).toEqual([]);
  });

  it('no next/font call sets `fallback`, which suppresses the size-matched fallback face', () => {
    const layout = code(join(SRC, 'app', '[locale]', 'layout.tsx'));
    expect(layout).not.toMatch(/\bfallback\s*:/);
    // Still asking for the automatic fallback where it is configured.
    expect(layout).toMatch(/adjustFontFallback:\s*true/);
  });

  it('the stacks are set on <html>', () => {
    const layout = code(join(SRC, 'app', '[locale]', 'layout.tsx'));
    expect(layout).toMatch(/style=\{fontStacks\}/);
  });
});
