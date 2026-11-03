/** Punctuation that opens a word: drawn on its right in a right-to-left line. */
const OPENING = '«([{"“‘\'<‹„¿¡';
/** Punctuation that closes a word, Latin and Arabic forms: drawn on its left. */
const CLOSING = '.,!?:;،؛؟…»)]}"”’\'>›';

const escape = (chars: string) => chars.replace(/[\]\\^-]/gu, '\\$&');
const EDGES = new RegExp(`^([${escape(OPENING)}]*)(.*?)([${escape(CLOSING)}]*)$`, 'u');

/** An Arabic letter. Arabic-Indic digits are numbers, drawn left to right. */
const ARABIC_LETTER = /(?=\p{L})\p{Script=Arabic}/u;
/** A letter or a digit of any script: a token without one is only punctuation. */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Bidi-mirrored pairs (Unicode BidiMirroring.txt): in a right-to-left line the
 * browser draws each as its mirror image, so an opening bracket still opens
 * toward the word. Satori draws glyphs as they are, so the swap is done here.
 */
const MIRROR: Readonly<Record<string, string>> = {
  '(': ')',
  ')': '(',
  '[': ']',
  ']': '[',
  '{': '}',
  '}': '{',
  '«': '»',
  '»': '«',
  '<': '>',
  '>': '<',
  '‹': '›',
  '›': '‹',
};

const NBSP = ' ';

export interface RtlWord {
  /** Opening punctuation, in reading order; drawn on the word's right. */
  leading: string;
  /** An Arabic word, or a run of words without Arabic letters (Latin, numbers). */
  letters: string;
  /** Closing punctuation, in reading order; drawn on the word's left. */
  punctuation: string;
}

interface Group {
  /** Punctuation-only tokens that came before the line's first word. */
  head: string[];
  words: string[];
  /** Punctuation-only tokens after the last word, not yet inside a run. */
  tail: string[];
  ltr: boolean;
}

/**
 * A line's words in reading order, each with its punctuation split off.
 *
 * Words without Arabic letters that follow one another (a brand name, a
 * number written "1 000") are one item: the browser draws such a run left to
 * right inside the line, so splitting it would reverse "Too Fresh To Waste".
 * A token that is only punctuation joins the word before it (the first word,
 * if the line opens with one), so no word is drawn empty.
 */
export function rtlWords(text: string): RtlWord[] {
  const groups: Group[] = [];
  let head: string[] = [];

  for (const token of text.trim().split(/\s+/u).filter(Boolean)) {
    const last = groups.at(-1);
    if (!LETTER_OR_DIGIT.test(token)) {
      if (last) last.tail.push(token);
      else head.push(token);
    } else if (!ARABIC_LETTER.test(token) && last?.ltr) {
      // Punctuation between two Latin words stays inside their run.
      last.words.push(...last.tail, token);
      last.tail = [];
    } else {
      groups.push({ head, words: [token], tail: [], ltr: !ARABIC_LETTER.test(token) });
      head = [];
    }
  }

  return groups.map(group => {
    const joined = group.words.join(' ');
    const [, opening = '', letters = joined, closing = ''] = EDGES.exec(joined) ?? [];
    return {
      leading: group.head.map(mark => mark + NBSP).join('') + opening,
      letters,
      punctuation: closing + group.tail.map(mark => NBSP + mark).join(''),
    };
  });
}

/**
 * Punctuation in reading order, as a left-to-right box must hold it to look
 * the way a browser draws it in a right-to-left line: reversed (the first mark
 * read sits next to the word) and each mirrored pair swapped.
 */
export function forRtlDrawing(marks: string): string {
  return [...marks]
    .reverse()
    .map(mark => MIRROR[mark] ?? mark)
    .join('');
}

/**
 * A right-to-left line for next/og (`ImageResponse`).
 *
 * Satori shapes each Arabic word correctly but has no bidi algorithm: it lays
 * a line out left to right, so an Arabic sentence came out with its words in
 * reverse order and each full stop on the right of its word. The line is laid
 * out here instead: one flex item per word (or Latin run), placed right to
 * left (`row-reverse`, wrapping onto right-aligned lines), with its opening
 * punctuation as an item on its right and its closing punctuation on its
 * left, where Arabic puts them. The parent must be `display: flex`, as satori
 * requires of any box holding more than one child.
 */
export function RtlLine({ text }: { text: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row-reverse',
        flexWrap: 'wrap',
        columnGap: '0.25em',
      }}
    >
      {rtlWords(text).map(({ leading, letters, punctuation }, index) => (
        // flexShrink 0: a squeezed word is broken inside its box, letter by
        // letter and left to right, so the line wraps between words instead.
        <div key={index} style={{ display: 'flex', flexDirection: 'row-reverse', flexShrink: 0 }}>
          {leading ? <span>{forRtlDrawing(leading)}</span> : null}
          <span>{letters}</span>
          {punctuation ? <span>{forRtlDrawing(punctuation)}</span> : null}
        </div>
      ))}
    </div>
  );
}
