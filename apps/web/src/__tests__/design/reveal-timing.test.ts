/**
 * The scroll-reveal entrance (`.sr-left`, `.sr-right`, `.sr-up`, `.sr-scale` in
 * globals.css): the /parcless-bag entrance the owner picked for every marketing
 * page (DESIGN.md §8.4), inside the §8.1 caps - a reveal is at most `slowest`
 * (750ms), the reduced-motion fade at most `slow` (350ms). It once ran for
 * 2.1s, with section delays stacked on top, and read as lag.
 *
 * Read from the stylesheet itself, because the timing is CSS: nothing in jsdom
 * runs an animation. The real-browser check is tests/visual.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import tailwindConfig from '../../../tailwind.config';

const css = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');

const REVEALED = [
  ".sr-left[data-revealed='true']",
  ".sr-right[data-revealed='true']",
  ".sr-up[data-revealed='true']",
  ".sr-scale[data-revealed='true']",
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every rule body whose selector list is exactly `selectors`. */
const rules = (selectors: string[]): string[] => {
  const list = selectors.map(escape).join(',\\s*');
  return Array.from(css.matchAll(new RegExp(`(?:^|[}\\s])${list}\\s*\\{([^}]*)\\}`, 'g'))).map(
    match => match[1] ?? '',
  );
};

/** The body of a single `@keyframes`. */
const keyframes = (name: string): string =>
  css.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n\\}`))?.[1] ?? '';

const ms = (value: string | undefined): number => {
  const match = value?.match(/^([\d.]+)(ms|s)$/);
  if (!match) return Number.NaN;
  return match[2] === 's' ? Number(match[1]) * 1000 : Number(match[1]);
};

const declaration = (block: string, property: string): string | undefined =>
  block.match(new RegExp(`${property}:\\s*([^;]+);`))?.[1]?.trim();

describe('scroll-reveal timing (DESIGN.md §8.1, §8.4)', () => {
  // The four-selector list appears twice: the entrance, then its reduced-motion override.
  const [entrance = '', reduced = ''] = rules(REVEALED);

  it('finds the entrance and the reduced-motion rule', () => {
    expect(rules(REVEALED)).toHaveLength(2);
  });

  it('enters in 700ms, within slowest (750ms)', () => {
    expect(ms(declaration(entrance, 'animation-duration'))).toBe(700);
  });

  it('eases on the gentle ease-out of /parcless-bag', () => {
    expect(declaration(entrance, 'animation-timing-function')).toBe(
      'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
    );
  });

  it('scales the authored stagger delays with the shorter entrance', () => {
    expect(declaration(entrance, 'animation-delay')).toBe('calc(var(--sr-delay, 0s) / 3)');
  });

  it('holds the start state through the delay and lets go at the end', () => {
    // `forwards` or `both` would pin the final keyframe over the element's own
    // opacity and translate after the entrance.
    expect(declaration(entrance, 'animation-fill-mode')).toBe('backwards');
  });

  it('fades within slow (350ms), with no movement, under reduced motion', () => {
    expect(ms(declaration(reduced, 'animation-duration'))).toBeLessThanOrEqual(350);
    expect(declaration(reduced, 'animation-name')).toBe('sr-fade');
    expect(keyframes('sr-fade')).not.toMatch(/translate|scale/);
  });

  it('rises 36px, through the translate property rather than transform', () => {
    expect(keyframes('sr-rise')).toMatch(/translate:\s*0 36px/);
    ['sr-rise', 'sr-slide', 'sr-grow', 'sr-fade'].forEach(name => {
      expect(keyframes(name)).toMatch(/opacity:\s*0/);
      expect(keyframes(name)).not.toMatch(/transform/);
    });
  });

  it('never sets transform or transition, so a card keeps its own tilt and hover', () => {
    rules(REVEALED).forEach(block => expect(block).not.toMatch(/\b(transform|transition)\s*:/));
  });

  it('reveals each element on its own flag, never all of a section at once', () => {
    expect(css).not.toMatch(/\[data-revealed='true'\]\s+\.sr-(left|right|up|scale)/);
  });

  it('staggers in 100ms steps once the third is applied', () => {
    [1, 2, 3, 4].forEach(step => {
      const [block = ''] = rules([`.sr-d${step}`]);
      expect(Math.round(ms(declaration(block, '--sr-delay')) / 3)).toBe(step * 100);
    });
  });
});

/**
 * `animate-fade`, the reduced-motion form of a load entrance (the /companies
 * hero): the same fade as the scroll reveal's, so §8.3 rule 3 has one meaning
 * across the site.
 */
describe('the reduced-motion entrance utility (DESIGN.md §8.3 rule 3)', () => {
  // Tailwind types `extend` entries loosely (a value or a theme function); the
  // `animation` map in tailwind.config.ts is a plain object of strings, and a
  // wrong shape leaves every field undefined, which fails each test below.
  const [name, duration, easing, fill] =
    (tailwindConfig.theme?.extend?.['animation'] as Record<string, string> | undefined)?.[
      'fade'
    ]?.split(' ') ?? [];

  it('is the scroll reveal fade, opacity only', () => {
    expect(name).toBe('sr-fade');
    expect(keyframes('sr-fade')).toMatch(/opacity:\s*0/);
    expect(keyframes('sr-fade')).not.toMatch(/translate|scale|transform/);
  });

  it('lasts slow (350ms), on the reveal fade easing', () => {
    expect(ms(duration)).toBe(350);
    expect(easing).toBe('ease');
  });

  it('holds the start state through a delay, so a staggered line never flashes', () => {
    expect(fill).toBe('both');
  });
});
