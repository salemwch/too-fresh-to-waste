/**
 * The brand leaf exists in two colours: `green-logo.svg` (brand teal, for
 * light grounds) and `leaf-logo.svg` (white, for dark grounds such as
 * onboarding). They are one drawing. Edited apart, they drifted: the white
 * centre leaf sat one unit lower than the green one (fixed 2026-11-01). This
 * holds them identical once the paint colour is set aside.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { colorTokens } from '@/design-system/tokens/colors';

const IMAGES = join(__dirname, '..');
const read = (name: string): string => readFileSync(join(IMAGES, name), 'utf8');
const HEX = /#[0-9a-f]{6}\b/giu;
const colours = (svg: string): string[] =>
  [...new Set(svg.match(HEX) ?? [])].map(c => c.toUpperCase());

const GREEN = read('green-logo.svg');
const WHITE = read('leaf-logo.svg');

describe('brand leaf: one drawing in two colours', () => {
  it('each file paints in one colour: brand teal and white', () => {
    expect(colours(GREEN)).toEqual([colorTokens.base.primary[500].toUpperCase()]);
    expect(colours(WHITE)).toEqual(['#FFFFFF']);
  });

  it('the two files are identical apart from that colour', () => {
    expect(WHITE.replace(HEX, '<paint>')).toBe(GREEN.replace(HEX, '<paint>'));
  });
});
