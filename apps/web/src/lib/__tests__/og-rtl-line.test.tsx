import type { ReactElement } from 'react';

import { forRtlDrawing, RtlLine, rtlWords } from '../og-rtl-line';

/**
 * Satori has no bidi algorithm, so the Arabic Open Graph card lays its lines
 * out itself (see og-rtl-line.tsx). Rendered output is checked against a
 * browser by hand and fetched for real in tests/visual/og-image.spec.ts; this
 * pins the word split and the box order the layout depends on.
 */

const NBSP = ' ';
const word = (letters: string, punctuation = '', leading = '') => ({
  leading,
  letters,
  punctuation,
});

describe('rtlWords', () => {
  it('keeps reading order and splits closing punctuation off its word', () => {
    expect(rtlWords('قلّل هدر الطعام. وفّر المال.')).toEqual([
      word('قلّل'),
      word('هدر'),
      word('الطعام', '.'),
      word('وفّر'),
      word('المال', '.'),
    ]);
  });

  it.each([
    ['Arabic comma', 'نعم، شكرا', [word('نعم', '،')]],
    ['Arabic question mark', 'لماذا؟', [word('لماذا', '؟')]],
    ['several marks', 'حقا؟!', [word('حقا', '؟!')]],
    ['closing guillemet', 'كلمة» أخرى', [word('كلمة', '»')]],
    ['closing parenthesis', 'كلمة) أخرى', [word('كلمة', ')')]],
    ['ellipsis', 'وبعد…', [word('وبعد', '…')]],
  ])('splits the %s', (_, text, expected) => {
    expect(rtlWords(text)).toEqual(expect.arrayContaining(expected));
  });

  it.each([
    ['guillemet', '«كلمة', word('كلمة', '', '«')],
    ['parenthesis', '(كلمة', word('كلمة', '', '(')],
    ['straight quote', '"كلمة', word('كلمة', '', '"')],
    ['curly quote', '“كلمة', word('كلمة', '', '“')],
    ['bracket', '[كلمة', word('كلمة', '', '[')],
  ])('splits a leading %s off its word', (_, text, expected) => {
    expect(rtlWords(text)).toEqual([expected]);
  });

  it('splits both ends of a quoted word', () => {
    expect(rtlWords('قال «نعم».')).toEqual([word('قال'), word('نعم', '».', '«')]);
  });

  it('leaves a number with a percent sign whole: it is drawn left to right', () => {
    expect(rtlWords('حتى 90% على')).toEqual([word('حتى'), word('90%'), word('على')]);
  });

  it('keeps consecutive Latin words as one left-to-right item, in their own order', () => {
    expect(rtlWords('مع Too Fresh To Waste اليوم')).toEqual([
      word('مع'),
      word('Too Fresh To Waste'),
      word('اليوم'),
    ]);
  });

  it('keeps a number with a thousands space as one item', () => {
    expect(rtlWords('أكثر من 1 000 وجبة')).toEqual([
      word('أكثر'),
      word('من'),
      word('1 000'),
      word('وجبة'),
    ]);
  });

  it('treats Arabic-Indic digits as a left-to-right number, not as Arabic letters', () => {
    expect(rtlWords('من ١ ٠٠٠ وجبة')).toEqual([word('من'), word('١ ٠٠٠'), word('وجبة')]);
  });

  it('keeps punctuation between Latin words inside their run, and splits it at the run ends', () => {
    expect(rtlWords('جرّب «Too Good, To Go». الآن')).toEqual([
      word('جرّب'),
      word('Too Good, To Go', '».', '«'),
      word('الآن'),
    ]);
    expect(rtlWords('مع Fresh - Waste اليوم')).toEqual([
      word('مع'),
      word('Fresh - Waste'),
      word('اليوم'),
    ]);
  });

  it('a Latin run that ends a sentence keeps its closing mark outside the run', () => {
    expect(rtlWords('مع Too Fresh To Waste.')).toEqual([
      word('مع'),
      word('Too Fresh To Waste', '.'),
    ]);
  });

  it('attaches a token that is only punctuation to the word before it, space kept', () => {
    expect(rtlWords('هدر الطعام . وفّر')).toEqual([
      word('هدر'),
      word('الطعام', `${NBSP}.`),
      word('وفّر'),
    ]);
    expect(rtlWords('هدر - الطعام')).toEqual([word('هدر', `${NBSP}-`), word('الطعام')]);
    expect(rtlWords('مع Fresh - اليوم')).toEqual([
      word('مع'),
      word('Fresh', `${NBSP}-`),
      word('اليوم'),
    ]);
  });

  it('a line that opens with a punctuation token attaches it to the first word', () => {
    expect(rtlWords('« كلمة »')).toEqual([word('كلمة', `${NBSP}»`, `«${NBSP}`)]);
    // Only the first word: the words after it open with nothing.
    expect(rtlWords('« كلمة أخرى »')).toEqual([
      word('كلمة', '', `«${NBSP}`),
      word('أخرى', `${NBSP}»`),
    ]);
  });

  it('draws nothing for a line of punctuation only, rather than an empty word', () => {
    expect(rtlWords('. !')).toEqual([]);
  });

  it('ignores runs of spaces and spaces at either end', () => {
    expect(rtlWords('  هدر   الطعام ')).toEqual([word('هدر'), word('الطعام')]);
  });

  it('gives no words for an empty line', () => {
    expect(rtlWords('')).toEqual([]);
    expect(rtlWords('   ')).toEqual([]);
  });
});

describe('forRtlDrawing', () => {
  it.each([
    ['(', ')'],
    [')', '('],
    ['[', ']'],
    [']', '['],
    ['{', '}'],
    ['}', '{'],
    ['«', '»'],
    ['»', '«'],
    ['<', '>'],
    ['>', '<'],
    ['‹', '›'],
    ['›', '‹'],
  ])('mirrors %s as the browser does in a right-to-left line', (mark, drawn) => {
    expect(forRtlDrawing(mark)).toBe(drawn);
  });

  it('leaves marks without a mirror image alone', () => {
    expect(forRtlDrawing('.')).toBe('.');
    expect(forRtlDrawing('،')).toBe('،');
  });

  it('reverses a run of marks: the first one in reading order sits next to the word', () => {
    // "حقا؟!" reads ؟ then !, so ؟ touches the word and ! is further left.
    expect(forRtlDrawing('؟!')).toBe('!؟');
    expect(forRtlDrawing('».')).toBe('.«');
  });

  it('gives nothing for nothing', () => {
    expect(forRtlDrawing('')).toBe('');
  });
});

type Box = ReactElement<{ style: Record<string, unknown>; children: unknown }>;

describe('RtlLine', () => {
  const line = RtlLine({ text: 'هدر «الطعام».' }) as Box;
  const words = line.props.children as Box[];
  const parts = (box: Box) => box.props.children as [Box | null, Box, Box | null];

  it('places words right to left, wrapping onto new lines', () => {
    expect(line.props.style).toMatchObject({
      display: 'flex',
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
    });
    expect(words.map(box => parts(box)[1].props.children)).toEqual(['هدر', 'الطعام']);
  });

  it('draws opening punctuation on the right of its word and closing on its left, mirrored', () => {
    // row-reverse: the first child is the rightmost.
    const [leading, letters, trailing] = parts(words[1]!);
    expect(words[1]!.props.style).toMatchObject({ display: 'flex', flexDirection: 'row-reverse' });
    // A word that shrank would be broken inside its box, letter by letter, left to right.
    expect(words.every(box => box.props.style['flexShrink'] === 0)).toBe(true);
    expect(leading!.props.children).toBe('»'); // «, mirrored
    expect(letters.props.children).toBe('الطعام');
    expect(trailing!.props.children).toBe('.«'); // ». reversed and mirrored
  });

  it('adds no punctuation box to a word without one', () => {
    expect(parts(words[0]!)[0]).toBeNull();
    expect(parts(words[0]!)[2]).toBeNull();
  });

  it('draws a Latin run as one box, left to right', () => {
    const [run] = (RtlLine({ text: 'Too Fresh To Waste' }) as Box).props.children as Box[];
    expect(parts(run!)[1].props.children).toBe('Too Fresh To Waste');
  });
});
