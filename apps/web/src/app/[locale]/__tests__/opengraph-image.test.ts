/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { RtlLine } from '@/lib/og-rtl-line';

import OGImage, { size } from '../opengraph-image';

/**
 * What the home page's Open Graph route hands to next/og, per locale.
 *
 * The renderer itself (satori + resvg) is ESM loading WebAssembly through
 * `import.meta.url`, which Jest's CommonJS runtime cannot load, so it is
 * replaced here by a recorder; `tests/visual/og-image.spec.ts` fetches the real
 * PNG from the production build. All three locales answered 500 until
 * 2026-11-03:
 * - ar: the font was a 300 KB HTML page saved under a .ttf name, loaded with an
 *   edge-runtime `fetch(new URL(…, import.meta.url))` that throws on Node;
 * - en, fr: `fonts: []` - next/og uses its default face only when the option
 *   is absent (`options.fonts || defaultFonts`), so they had no font at all.
 */

type Options = { width: number; height: number; fonts?: { name: string; data: Buffer }[] };
type Node = { type: unknown; props: { children?: unknown } } | string | number | null | undefined;
// `mock` prefix: jest hoists this factory above the imports and only lets it
// reach variables named so.
const mockRendered: { element: Node; options: Options }[] = [];
jest.mock('next/og', () => ({
  ImageResponse: class {
    constructor(element: Node, options: Options) {
      mockRendered.push({ element, options });
    }
  },
}));

/*
 * The route reads the font with `node:fs/promises`. The real read stays (the
 * Arabic test compares its bytes); the spy says when it happens and lets one
 * read fail.
 */
jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, readFile: jest.fn(actual.readFile) };
});

const FONT_PATH = join(process.cwd(), 'assets/fonts/noto-sans-arabic-700.ttf');

type Route = { OGImage: typeof OGImage; readFile: jest.Mock };

/**
 * A copy of the route with its own module state: the font is read once per
 * process and then kept, so a read count or a first failure is observable
 * only on a fresh module.
 */
function freshRoute(): Route {
  let route: Route | undefined;
  jest.isolateModules(() => {
    route = {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- a fresh module instance needs require
      OGImage: (require('../opengraph-image') as { default: typeof OGImage }).default,
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- the same registry's spy
      readFile: (require('node:fs/promises') as { readFile: jest.Mock }).readFile,
    };
  });
  return route!;
}

async function render(locale: string): Promise<{ element: Node; options: Options }> {
  mockRendered.length = 0;
  await OGImage({ params: Promise.resolve({ locale }) });
  expect(mockRendered).toHaveLength(1);
  return mockRendered[0]!;
}

async function optionsFor(locale: string): Promise<Options> {
  const { options } = await render(locale);
  return options;
}

/** Every element of the tree, function components expanded as satori does. */
function elements(node: unknown): { type: unknown; props: { children?: unknown } }[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object') return [];
  const element = node as { type: unknown; props: { children?: unknown } };
  const expanded =
    typeof element.type === 'function'
      ? (element.type as (props: unknown) => unknown)(element.props)
      : element.props.children;
  return [element, ...elements(expanded)];
}

/** All text drawn on the card. */
function texts(node: unknown): string[] {
  return elements(node).flatMap(({ props }) =>
    [props.children].flat().filter((child): child is string => typeof child === 'string'),
  );
}

describe.each(['en', 'fr'])('Open Graph image (%s)', locale => {
  it('leaves the font to next/og, which then uses its default face', async () => {
    const options = await optionsFor(locale);
    expect(options).not.toHaveProperty('fonts');
    expect(options).toMatchObject(size);
  });
});

describe('Open Graph image (ar)', () => {
  it('draws with the Arabic face, read from the deployed assets folder', async () => {
    const options = await optionsFor('ar');
    expect(options.fonts).toHaveLength(1);
    expect(options.fonts![0]!.name).toBe('NotoSansArabic');
    expect(options.fonts![0]!.data.equals(readFileSync(FONT_PATH))).toBe(true);
    expect(options).toMatchObject(size);
  });

  it('lays the title and the subtitle out right to left, since satori cannot', async () => {
    const { element } = await render('ar');
    expect(elements(element).filter(({ type }) => type === RtlLine)).toHaveLength(2);
  });

  it('has no lam-alef, a ligature the subset font cannot form (scripts/subset-og-font.mjs)', async () => {
    const { element } = await render('ar');
    const drawn = texts(element).join(' ');
    expect(drawn).toMatch(/[؀-ۿ]/u); // the walk did reach the Arabic copy
    expect(drawn).not.toMatch(LAM_ALEF);
  });
});

/**
 * Lam, then any harakat (U+064B-065F, U+0670, which do not break the
 * ligature), then an alef: with madda, hamza above or below, plain, or wasla.
 */
const LAM_ALEF = /ل[ً-ٰٟ]*[آأإاٱ]/u;

describe('the lam-alef guard', () => {
  it.each([
    ['plain alef', 'لا'],
    ['alef with madda', 'لآ'],
    ['alef with hamza above', 'لأ'],
    ['alef with hamza below', 'لإ'],
    ['alef wasla', 'لٱ'],
    ['a fatha between', 'لَا'],
    ['shadda and fatha between', 'لَّا'],
    ['a superscript alef between', 'لٰا'],
  ])('catches lam + %s', (_, text) => {
    expect(text).toMatch(LAM_ALEF);
  });

  it.each([
    ['lam then another letter', 'لم'],
    ['alef then lam', 'ال'],
    ['lam, a space, then alef', 'ل ا'],
  ])('lets %s through', (_, text) => {
    expect(text).not.toMatch(LAM_ALEF);
  });
});

describe('reading the Arabic font', () => {
  it('reads nothing while en and fr render: their card uses the default face', async () => {
    const { OGImage: route, readFile } = freshRoute();
    readFile.mockClear();
    await route({ params: Promise.resolve({ locale: 'en' }) });
    await route({ params: Promise.resolve({ locale: 'fr' }) });
    expect(readFile).not.toHaveBeenCalled();

    await route({ params: Promise.resolve({ locale: 'ar' }) });
    await route({ params: Promise.resolve({ locale: 'ar' }) });
    expect(readFile).toHaveBeenCalledTimes(1); // then kept
  });

  it('does not keep a failed read: the render after it reads again and draws', async () => {
    const { OGImage: route, readFile } = freshRoute();
    readFile.mockClear();
    readFile.mockRejectedValueOnce(new Error('EIO'));
    await expect(route({ params: Promise.resolve({ locale: 'ar' }) })).rejects.toThrow('EIO');

    mockRendered.length = 0;
    await route({ params: Promise.resolve({ locale: 'ar' }) });
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(mockRendered).toHaveLength(1);
    expect(mockRendered[0]!.options.fonts![0]!.data.equals(readFileSync(FONT_PATH))).toBe(true);
  });
});

describe.each(['en', 'fr'])('Open Graph image (%s) layout', locale => {
  it('keeps the browser-like text flow: no right-to-left line', async () => {
    const { element } = await render(locale);
    expect(elements(element).some(({ type }) => type === RtlLine)).toBe(false);
  });
});

describe('the Arabic font file', () => {
  const font = readFileSync(FONT_PATH);

  it('is TrueType or OpenType, the formats satori reads (not woff2, not HTML)', () => {
    // 0x00010000 = TrueType outlines; 'OTTO' = CFF outlines.
    expect([0x00010000, 0x4f54544f]).toContain(font.readUInt32BE(0));
  });

  /*
   * Satori shapes every Arabic word through `rlig` when the font has it, and
   * the master's `rlig` holds a lookup satori cannot apply: every /ar render
   * threw (scripts/subset-og-font.mjs). Without init / medi / fina the letters
   * would not join.
   */
  it('has no `rlig` feature, which crashes satori, and keeps the joining forms', () => {
    const features = gsubFeatureTags(font);
    expect(features).not.toContain('rlig');
    expect(features).toEqual(expect.arrayContaining(['init', 'medi', 'fina']));
  });

  it('is Noto Sans Arabic, the upstream master the mobile app keeps', () => {
    const familyUtf16 = Buffer.from('Noto Sans Arabic', 'utf16le').swap16();
    expect(font.includes(familyUtf16)).toBe(true);
  });
});

/** The feature tags in a TrueType / OpenType font's GSUB FeatureList (OpenType spec, GSUB header). */
function gsubFeatureTags(font: Buffer): string[] {
  const tableCount = font.readUInt16BE(4);
  for (let i = 0; i < tableCount; i++) {
    const record = 12 + i * 16;
    if (font.toString('latin1', record, record + 4) !== 'GSUB') continue;
    const gsub = font.readUInt32BE(record + 8);
    const featureList = gsub + font.readUInt16BE(gsub + 6);
    const featureCount = font.readUInt16BE(featureList);
    return Array.from({ length: featureCount }, (_, f) => {
      const tag = featureList + 2 + f * 6;
      return font.toString('latin1', tag, tag + 4);
    });
  }
  return [];
}
