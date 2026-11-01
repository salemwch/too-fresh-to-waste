/**
 * The launch mark must be visible on the launch background. Jest stubs every
 * `.svg` import, so a white mark on the cream ground (`leaf-logo.svg` instead of
 * `green-logo.svg`, shipped once on 2026-11-01) passes every render test. This
 * reads the file LaunchView imports and holds each colour it draws with to
 * WCAG 1.4.11 non-text contrast (3:1) against `colorTokens.light.background`.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { colorTokens } from '@/design-system/tokens/colors';
import { contrastRatio } from '@/test-utils/contrast';

const SRC = join(__dirname, '..', '..');
const NON_TEXT_MIN = 3;
const GROUND = colorTokens.light.background;

/** Every colour an SVG paints with (stroke and fill, attribute or style), as #RRGGBB. */
function paintColours(svgPath: string): string[] {
  const svg = readFileSync(svgPath, 'utf8');
  const found = [...svg.matchAll(/(?:stroke|fill)\s*[:=]\s*"?\s*(#[0-9a-f]{3,6})\b/giu)].map(m =>
    m[1]!.toUpperCase(),
  );
  return [...new Set(found)].map(hex =>
    hex.length === 4 ? `#${[...hex.slice(1)].map(c => c + c).join('')}` : hex,
  );
}

const launchView = readFileSync(join(SRC, 'navigation', 'LaunchView.tsx'), 'utf8');
const imported = /from '@\/(assets\/images\/[\w-]+\.svg)'/u.exec(launchView)?.[1];

describe('launch mark contrast', () => {
  it('LaunchView draws an SVG mark', () => {
    expect(imported).toBeDefined();
  });

  it('every colour of that mark stands out on the launch background (3:1)', () => {
    const colours = paintColours(join(SRC, imported!));
    expect(colours.length).toBeGreaterThan(0);
    const tooFaint = colours
      .map(colour => ({ colour, ratio: contrastRatio(colour, GROUND) }))
      .filter(({ ratio }) => ratio < NON_TEXT_MIN);
    expect(tooFaint).toEqual([]);
  });

  it('would catch the white mark (the check can tell them apart)', () => {
    const white = paintColours(join(SRC, 'assets', 'images', 'leaf-logo.svg'));
    expect(white).toEqual(['#FFFFFF']);
    expect(contrastRatio('#FFFFFF', GROUND)).toBeLessThan(NON_TEXT_MIN);
  });
});
