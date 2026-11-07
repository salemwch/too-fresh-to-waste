/**
 * The handover code field's input rules. Four digits for a new order, six for
 * one placed before the change, nothing else; Arabic keyboards type their own
 * digits, which must count as the same code.
 */

import { isCompleteHandoverCode, toAsciiDigits, toHandoverCodeInput } from '../handoverCode';

describe('toAsciiDigits', () => {
  it.each([
    ['٠١٢٣٤٥٦٧٨٩', '0123456789'],
    ['۰۱۲۳۴۵۶۷۸۹', '0123456789'],
    ['0427', '0427'],
    ['٠4٢7', '0427'],
    ['', ''],
  ])('%p -> %p', (input, expected) => {
    expect(toAsciiDigits(input)).toBe(expected);
  });
});

describe('toHandoverCodeInput', () => {
  it.each([
    ['0427', '0427'],
    ['٠٤٢٧', '0427'],
    ['04 27', '0427'],
    ['04-27', '0427'],
    ['a1b2', '12'],
    ['1234567', '123456'],
    // A paste longer than six characters that holds six digits keeps all six:
    // the cap counts digits, after normalising, not what was pasted.
    ['١٢٣ ٤٥٦', '123456'],
    ['12 34 56', '123456'],
    ['Code: ٠٤٢٧.', '0427'],
    ['', ''],
  ])('%p keeps %p', (input, expected) => {
    expect(toHandoverCodeInput(input)).toBe(expected);
  });

  it('caps at the longest code still in use', () => {
    expect(toHandoverCodeInput('9'.repeat(20))).toHaveLength(6);
  });
});

describe('isCompleteHandoverCode', () => {
  it.each(['0000', '0427', '9999', '123456', '000000'])('accepts %p', code => {
    expect(isCompleteHandoverCode(code)).toBe(true);
  });

  // Five digits is neither a new code nor an old one.
  it.each(['', '1', '123', '12345', '1234567', '12a4', '٠٤٢٧', ' 0427'])('refuses %p', code => {
    expect(isCompleteHandoverCode(code)).toBe(false);
  });
});
