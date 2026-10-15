/**
 * The scroll-reveal entrance (`.sr-left`, `.sr-right`, `.sr-up`, `.sr-scale` in
 * globals.css) stays inside DESIGN.md §8.1: a reveal is at most `slowest`
 * (750ms), and the reduced-motion fade at most `slow` (350ms). It once ran for
 * 2.1s, with section delays stacked on top, and read as lag.
 *
 * Read from the stylesheet itself, because the durations are CSS: nothing in
 * jsdom runs a transition. The real-browser check is tests/visual.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');

/** The rule block for the four reveal classes, normal or reduced-motion. */
const revealBlocks = (): string[] =>
  Array.from(css.matchAll(/\.sr-left,\s*\.sr-right,\s*\.sr-up,\s*\.sr-scale\s*\{([^}]*)\}/g)).map(
    match => match[1] ?? '',
  );

const durationsMs = (block: string): number[] =>
  Array.from(block.matchAll(/(opacity|transform)\s+([\d.]+)(ms|s)/g)).map(match => {
    const value = Number(match[2]);
    return match[3] === 's' ? value * 1000 : value;
  });

describe('scroll-reveal timing (DESIGN.md §8.1)', () => {
  it('finds the normal and the reduced-motion reveal rules', () => {
    expect(revealBlocks()).toHaveLength(2);
  });

  it('enters within slowest (750ms)', () => {
    const [normal = ''] = revealBlocks();
    const durations = durationsMs(normal);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(ms => expect(ms).toBeLessThanOrEqual(750));
  });

  it('fades within slow (350ms) under reduced motion', () => {
    const [, reduced = ''] = revealBlocks();
    const durations = durationsMs(reduced);
    expect(durations.length).toBeGreaterThan(0);
    durations.forEach(ms => expect(ms).toBeLessThanOrEqual(350));
  });

  it('scales the authored stagger delays with the shorter entrance', () => {
    revealBlocks().forEach(block => {
      expect(block).toMatch(/transition-delay:\s*calc\(var\(--sr-delay, 0s\) \/ 3\)/);
    });
  });
});
