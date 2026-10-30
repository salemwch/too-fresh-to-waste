/// <reference lib="es2022.intl" />
/**
 * Text measured as people see it: one grapheme per visible character, so an
 * emoji family or an accented letter typed as two code points counts once. The
 * backend compiles against lib ES2020; Intl.Segmenter (Node 24 ICU) comes from
 * the reference above.
 */

/** First-strong isolate / pop directional isolate (Unicode UAX #9). */
export const FSI = '⁨';
export const PDI = '⁩';

const ISOLATES = /[⁦-⁩]/g;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function graphemesOf(text: string): string[] {
  return Array.from(segmenter.segment(text), part => part.segment);
}

/** Visible length: isolates are invisible and do not count. */
export function visibleLength(text: string): number {
  return graphemesOf(text.replace(ISOLATES, '')).length;
}

/** At most `max` graphemes, the ellipsis included; never cuts inside a grapheme. */
export function truncateGraphemes(text: string, max: number): string {
  const parts = graphemesOf(text);
  if (parts.length <= max) {
    return text;
  }
  return `${parts
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}
