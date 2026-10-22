import { CircleMark } from './CircleMark';
import { HighlighterMark } from './HighlighterMark';
import { MarkerUnderline } from './MarkerUnderline';

import type { MarkTiming, MarkTone } from './shared';
import type { ReactNode } from 'react';

/** A letter, combining mark or digit in any script: what a word is made of. */
const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

/** Where `word` occurs in `text` as a whole word, not inside a longer one. */
function wholeWordAt(text: string, word: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = text[at - 1];
    const after = text[at + word.length];
    if ((!before || !WORD_CHAR.test(before)) && (!after || !WORD_CHAR.test(after))) {
      found.push(at);
    }
  }
  return found;
}

/**
 * Marks one word inside copy that does not come from the messages (a data
 * module, an inline object), where there is no tag to place it.
 *
 * The word must occur exactly once, and as a whole word. Inside a longer one
 * ("Tunis" in "Tunisie", "تونس" in "بتونس", or a name followed by an Arabic
 * diacritic) the loop would split joined letters, so it is refused. Missing,
 * repeated or partial, the text renders plain rather than marking a guess, and
 * the caller's test - `locations-marks.test.tsx` for the cities, the
 * Playwright PAGES table for the blog - is what catches that.
 */
export function markWordIn(
  text: string,
  word: string,
  mark: (chunks: ReactNode) => ReactNode,
): ReactNode {
  const found = word ? wholeWordAt(text, word) : [];
  if (found.length !== 1) return text;
  const at = found[0] ?? 0;

  return (
    <>
      {text.slice(0, at)}
      {mark(word)}
      {text.slice(at + word.length)}
    </>
  );
}

/**
 * next-intl rich-text handlers for the three word marks, so a page reads
 * `t.rich('title', { circled: marks.circled('gold') })` rather than spelling
 * the same component out at every heading (DESIGN.md §13.14 Placement). The
 * tag names are the ones `handdrawn-tags.test.ts` sweeps for.
 */
export const marks = {
  circled:
    (tone: MarkTone, timing: MarkTiming = {}) =>
    (chunks: ReactNode) => (
      <CircleMark tone={tone} {...timing}>
        {chunks}
      </CircleMark>
    ),
  underlined:
    (tone: MarkTone, { dot = false, ...timing }: MarkTiming & { dot?: boolean } = {}) =>
    (chunks: ReactNode) => (
      <MarkerUnderline tone={tone} dot={dot} {...timing}>
        {chunks}
      </MarkerUnderline>
    ),
  highlighted:
    (timing: MarkTiming = {}) =>
    (chunks: ReactNode) => <HighlighterMark {...timing}>{chunks}</HighlighterMark>,
};
