import { ARABIC_DIGIT_PAIRS, DECIMAL_MARKS, toAsciiDigits, toAsciiNumber } from '../ascii-digits';

describe('toAsciiDigits', () => {
  it.each([
    ['٠١٢٣٤٥٦٧٨٩', '0123456789'],
    ['۰۱۲۳۴۵۶۷۸۹', '0123456789'],
    ['0427', '0427'],
    ['٠4٢7', '0427'],
    ['١٫٥ كغ', '1٫5 كغ'],
    ['', ''],
  ])('%p -> %p', (input, expected) => {
    expect(toAsciiDigits(input)).toBe(expected);
  });
});

describe('toAsciiNumber', () => {
  it.each([
    ['١٫٥', '1.5'],
    ['1,5', '1.5'],
    ['۲.۷۵', '2.75'],
    ['12', '12'],
    ['abc', 'abc'],
  ])('%p -> %p', (input, expected) => {
    expect(toAsciiNumber(input)).toBe(expected);
  });
});

describe('the tables an aggregation reads', () => {
  it('pairs every Arabic-Indic digit of both blocks with its ASCII digit', () => {
    expect(ARABIC_DIGIT_PAIRS).toHaveLength(20);
    for (const [arabic, ascii] of ARABIC_DIGIT_PAIRS) {
      expect(toAsciiDigits(arabic)).toBe(ascii);
    }
  });

  it('lists the decimal marks toAsciiNumber reads as a point', () => {
    for (const mark of DECIMAL_MARKS) {
      expect(toAsciiNumber(`1${mark}5`)).toBe('1.5');
    }
  });
});
