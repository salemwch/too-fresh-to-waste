/**
 * @jest-environment node
 *
 * No raw hex colour in `src` (CLAUDE.md hard rule 4, DESIGN.md §19-E11). Code
 * paints with a Tailwind token class, reads a CSS variable (`var(--...)`,
 * `theme(...)` in a stylesheet, `tokenColor` in a script), or, where no
 * stylesheet reaches, takes the value from the one module that holds it.
 *
 * Scanned the way the audit counts (`#rgb` / `#rrggbb` in `.ts`, `.tsx` and
 * `.css` under `src`, tests excluded), except comments: a measured contrast
 * note naming the colour it measured paints nothing. In a script only what can
 * reach the page is read - string, template and JSX text - from the parsed
 * file, so a comment can never hide a value and a URL can never cut one off.
 *
 * A file whose hex is its content is listed below with the reason and the exact
 * values it may hold, so a new colour there fails too. Every entry must still
 * hold each of its values: the list only shrinks.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';

import { STANDALONE_TOKEN_COLORS } from '@/lib/brand-colors';
import { sourceFilesUnder } from '@/test-support/translation-keys';

const SRC = join(__dirname, '..', '..');

const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/giu;

/** Every value in the file is content, not paint: listed by reason only. */
const ANY = 'any';

interface Allowance {
  reason: string;
  /** The values it may hold, lower case; `ANY` where the hex is the content. */
  values: readonly string[] | typeof ANY;
}

/** DESIGN.md §19-E11, file by file. */
const ALLOWED = new Map<string, Allowance>([
  [
    'lib/brand-colors.ts',
    {
      reason: 'BRAND_PRIMARY_HEX, for what no stylesheet reaches (§19-E11)',
      values: ['#1e4448'],
    },
  ],
  [
    'lib/status-colors.ts',
    {
      reason: 'the status colours, the one source tailwind.config.ts builds them from',
      values: ['#2e7d32', '#d32f2f', '#f57c00', '#2196f3'],
    },
  ],
  [
    'app/[locale]/opengraph-image.tsx',
    { reason: 'Satori draws the image and runs no Tailwind', values: ANY },
  ],
  [
    'app/[locale]/(kit)/partner-kit/page.tsx',
    { reason: 'the print and swatch styles: the hex is the content', values: ANY },
  ],
  [
    'components/layout/Footer.tsx',
    {
      reason: 'the official Instagram and LinkedIn logos, drawn exactly (audit V7)',
      values: ['#fae100', '#fcb720', '#ff7950', '#ff1c74', '#6c1cd1', '#fff', '#007ab9'],
    },
  ],
  [
    'types/loyalty.ts',
    {
      reason: 'tier medal colours: no token holds them, a §20 decision is pending',
      values: ['#cd7f32', '#c0c0c0', '#ffd700', '#e5e4e2'],
    },
  ],
  [
    'app/[locale]/(marketing)/humanity-mission/page.tsx',
    {
      reason: 'being rewritten (donation-goal-choice task W); drop this entry with it',
      values: ['#ff7973'],
    },
  ],
]);

interface Found {
  value: string;
  line: number;
}

function hexIn(text: string, line: number): Found[] {
  return [...text.matchAll(HEX)].map(match => ({ value: match[0].toLowerCase(), line }));
}

/** The hex a script can put on the page: its string, template and JSX text. */
function scriptHex(path: string, source: string): Found[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found: Found[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateLiteralToken(node) ||
      node.kind === ts.SyntaxKind.JsxText
    ) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      found.push(...hexIn((node as ts.LiteralLikeNode).text, line + 1));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The hex a stylesheet paints with: everything outside its comments. */
function styleHex(source: string): Found[] {
  const blanked = source.replace(/\/\*[\s\S]*?\*\//gu, comment => comment.replace(/[^\n]/gu, ' '));
  return blanked.split('\n').flatMap((text, index) => hexIn(text, index + 1));
}

function hexOf(rel: string): Found[] {
  const source = readFileSync(join(SRC, rel), 'utf8');
  return rel.endsWith('.css') ? styleHex(source) : scriptHex(rel, source);
}

const FILES = sourceFilesUnder(SRC, /\.(tsx?|css)$/u).map(file =>
  relative(SRC, file).replace(/\\/gu, '/'),
);

describe('raw hex colours in src', () => {
  it('appear only where DESIGN.md §19-E11 allows them', () => {
    const offending = FILES.flatMap(rel => {
      const allowed = ALLOWED.get(rel)?.values;
      if (allowed === ANY) return [];
      return hexOf(rel)
        .filter(({ value }) => !allowed?.includes(value))
        .map(({ value, line }) => `${rel}:${line} ${value}`);
    });

    expect(offending).toEqual([]);
  });

  it.each([...ALLOWED])('%s still holds every value it is allowed', rel => {
    const allowed = ALLOWED.get(rel)?.values;
    const present = new Set(hexOf(rel).map(({ value }) => value));
    if (allowed === ANY) {
      expect(present.size).toBeGreaterThan(0);
      return;
    }
    expect((allowed ?? []).filter(value => !present.has(value))).toEqual([]);
  });

  describe('the scanner', () => {
    it('reads strings, templates and JSX text, in any case', () => {
      const source = [
        "const a = 'text-[#ABCDEF]';",
        'const b = `x ${a} #abc y`;',
        'const c = <p>#123456</p>;',
      ].join('\n');
      expect(scriptHex('probe.tsx', source).map(({ value, line }) => `${line} ${value}`)).toEqual([
        '1 #abcdef',
        '2 #abc',
        '3 #123456',
      ]);
    });

    it('skips script and stylesheet comments, and is not cut off by a URL', () => {
      expect(
        scriptHex('probe.ts', "// #ffffff\n/* #000 */\nconst u = 'https://x.test/#fff';"),
      ).toEqual([{ value: '#fff', line: 3 }]);
      expect(styleHex('/* #ffffff\n #000 */\na { color: #0a0b0c; }')).toEqual([
        { value: '#0a0b0c', line: 3 },
      ]);
    });

    it('does not take a longer hex-like word for a colour', () => {
      expect(styleHex('a { color: #abcdefa; }')).toEqual([]);
    });
  });
});

describe('the token values the stylesheet-free pages paint with', () => {
  const css = readFileSync(join(SRC, 'app', 'globals.css'), 'utf8');
  const lightRoot = /:root\s*\{([\s\S]*?)\}/u.exec(css)?.[1] ?? '';

  it.each(Object.entries(STANDALONE_TOKEN_COLORS))('%s is its light :root token', (name, value) => {
    const declared = new RegExp(`--${name}:\\s*([^;]+);`, 'u').exec(lightRoot)?.[1]?.trim();
    expect(declared).toBeDefined();
    expect(value).toBe(`hsl(${declared})`);
  });
});
