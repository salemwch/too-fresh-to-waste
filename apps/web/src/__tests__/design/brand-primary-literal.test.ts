/**
 * @jest-environment node
 *
 * The brand primary (`#1E4448`, `primary-500`, `--primary`) is a token: code
 * paints it with a class (`bg-primary-500`, `border-primary-500/10`) or reads
 * the CSS variable (`tokenColor`), never a copy of its value. A copy does not
 * follow the theme and drifts the day the brand moves (CLAUDE.md hard rule 4).
 *
 * The only copies are where no stylesheet reaches, DESIGN.md §19-E11, and
 * they take the value from `BRAND_PRIMARY_HEX`, which is held here to the
 * Tailwind token and the light `--primary` in `globals.css`.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import tailwindConfig from '../../../tailwind.config';
import { BRAND_PRIMARY_HEX } from '@/lib/brand-colors';
import { sourceFilesUnder } from '@/test-support/translation-keys';

const SRC = join(__dirname, '..', '..');

/** DESIGN.md §19-E11: the files whose hex is their content, by value. */
const ALLOWED = new Map<string, string>([
  ['lib/brand-colors.ts', 'the one value, for the places below and §19-E11'],
  ['app/[locale]/opengraph-image.tsx', 'Satori draws the image and runs no Tailwind'],
  [
    'app/[locale]/(kit)/partner-kit/page.tsx',
    'the print and swatch styles: the hex is the content',
  ],
]);

/** `#1E4448` in any case, or its `rgb()` / `rgba()` triplet. */
const BRAND_PRIMARY_LITERAL = /#1e4448\b|rgba?\(\s*30\s*,\s*68\s*,\s*72\b/iu;

function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const light = l / 100;
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value =
      light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`.toUpperCase();
}

describe('the brand primary by value', () => {
  it('is the Tailwind primary-500 and the light --primary', () => {
    const primary = (
      tailwindConfig.theme?.extend?.colors as Record<string, Record<string, string>>
    )['primary'];
    expect(primary?.['500']?.toUpperCase()).toBe(BRAND_PRIMARY_HEX);

    const css = readFileSync(join(SRC, 'app', 'globals.css'), 'utf8');
    const light = /--primary:\s*(\d+)\s+(\d+)%\s+(\d+)%/u.exec(css);
    expect(light).not.toBeNull();
    const [, h, s, l] = light ?? [];
    expect(hslToHex(Number(h), Number(s), Number(l))).toBe(BRAND_PRIMARY_HEX);
  });

  it('is written out only where §19-E11 allows it', () => {
    const copies = sourceFilesUnder(SRC)
      .map(file => relative(SRC, file).replace(/\\/gu, '/'))
      .filter(rel => !ALLOWED.has(rel))
      .filter(rel => BRAND_PRIMARY_LITERAL.test(readFileSync(join(SRC, rel), 'utf8')));

    expect(copies).toEqual([]);
  });

  it('every allowed file still exists, so the list cannot go stale', () => {
    for (const rel of ALLOWED.keys()) {
      expect(() => readFileSync(join(SRC, rel), 'utf8')).not.toThrow();
    }
  });
});
