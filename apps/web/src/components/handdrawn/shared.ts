import type { CSSProperties } from 'react';

/**
 * The ink a mark is drawn in (DESIGN.md §13.14). Gold owns the dark teal
 * ground, brand-green the light one (§2.2). Pink is deliberately absent: it is
 * only ever the highlighter, which takes no tone, so no stroke can be pink.
 */
export type MarkTone = 'gold' | 'green';

export const TONE_CLASS: Record<MarkTone, string> = {
  gold: 'text-secondary',
  green: 'text-brand-green',
};

/**
 * When a mark draws itself in (DESIGN.md §13.14, §8.3 rule 6).
 *
 * - `load`: once, on page load. The hero, which has no reveal of its own.
 * - `reveal`: once, when the nearest `[data-revealed="true"]` ancestor
 *   appears - the sections that use `useScrollReveal`.
 * - `static`: drawn from the start.
 *
 * Every mode renders fully drawn with JS off or under reduced motion; the CSS
 * that animates is gated on both (globals.css).
 */
export type MarkPlay = 'load' | 'reveal' | 'static';

export const PLAY_CLASS: Record<MarkPlay, string> = {
  load: 'hd-play-load',
  reveal: 'hd-play-reveal',
  static: '',
};

/** The §8.1 durations a mark may use: `slowest` in the hero, `slower` elsewhere. */
export const MARK_DURATION = { slower: 500, slowest: 750 } as const;

export interface MarkTiming {
  play?: MarkPlay;
  /** Milliseconds after the page loads or the section reveals. */
  delay?: number;
  duration?: (typeof MARK_DURATION)[keyof typeof MARK_DURATION];
}

type TimingStyle = CSSProperties & Record<'--hd-delay' | '--hd-duration', string>;

export function timingStyle(delay: number, duration: number = MARK_DURATION.slower): TimingStyle {
  return { '--hd-delay': `${delay}ms`, '--hd-duration': `${duration}ms` };
}

/** Pen and marker strokes: round, in the current colour (§13.14 Strokes). */
export const INK_STROKE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** Every mark is decoration: out of the accessibility tree and the tab order. */
export const DECORATIVE = { 'aria-hidden': true, focusable: false } as const;
