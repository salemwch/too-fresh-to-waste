import {
  formatTunisianNumber,
  isTunisianNationalNumber,
  listingPhoneDigits,
  toE164,
} from '../signup-phone';

describe('listingPhoneDigits', () => {
  it.each([
    ['+21671123456', '71123456'],
    ['+21620123456', '20123456'],
  ])('reads the national digits of %s', (e164, digits) => {
    expect(listingPhoneDigits(e164)).toBe(digits);
  });

  it.each([
    ['no number (null)', null],
    ['no number (undefined)', undefined],
    ['an empty string', ''],
    ['a number outside Tunisia', '+33612345678'],
    ['a Tunisian number one digit short', '+2167112345'],
    ['a Tunisian number one digit long', '+216711234567'],
    ['a national number without the country code', '71123456'],
    ['letters after the prefix', '+216711234ab'],
  ])('asks instead for %s', (_label, value) => {
    expect(listingPhoneDigits(value)).toBeNull();
  });
});

describe('isTunisianNationalNumber', () => {
  it.each([
    ['', false],
    ['2012345', false],
    ['20123456', true],
    ['201234567', false],
    ['2012345a', false],
  ])('%s -> %s', (digits, expected) => {
    expect(isTunisianNationalNumber(digits)).toBe(expected);
  });
});

it('sends the international form', () => {
  expect(toE164('20123456')).toBe('+21620123456');
});

it('writes a number as it is written in Tunisia', () => {
  expect(formatTunisianNumber('71123456')).toBe('+216 71 123 456');
});
