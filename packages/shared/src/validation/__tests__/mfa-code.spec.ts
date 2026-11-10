import { toAsciiDigits } from '../../utils/ascii-digits';
import {
  MFA_APP_CODE_LENGTH,
  MFA_APP_CODE_PATTERN,
  MFA_BACKUP_CODE_LENGTH,
  MFA_BACKUP_CODE_PATTERN,
  MFA_CODE_PATTERN,
  isMfaAppCode,
  isMfaBackupCode,
  isMfaCode,
  normalizeMfaCode,
} from '../mfa-code';

/**
 * The two-step code rules the backend DTOs, the web code fields and the mobile
 * code fields all read. Moved here from web `lib/mfa-code.ts` and mobile
 * `utils/mfaCode.ts` (and its test), which each held a copy.
 *
 * One table: what the user types, what the server is sent, and whether that
 * is an app code and a backup code. Every row also checks:
 * - a typed value is accepted as it is only when it is already the server's
 *   form (the predicates never normalise);
 * - the web's former app-code field, which did not upper-case, reached the same
 *   verdict (upper-casing never turns a non-digit into a digit).
 */
describe('two-step codes', () => {
  // The web's `normaliseCode(value, false)` before the move.
  const formerWebAppReading = (typed: string): string => toAsciiDigits(typed).replace(/[\s-]/g, '');

  describe.each([
    ['six digits', '123456', '123456', true, false],
    ['eight digits', '12345678', '12345678', false, true],
    ['eight A-Z0-9', 'AB3DEF7H', 'AB3DEF7H', false, true],
    ['a lower-case backup code', 'ab3def7h', 'AB3DEF7H', false, true],
    ['spaces around and inside', ' 123 456 ', '123456', true, false],
    ['a dash', '123-456', '123456', true, false],
    ['a tab and a newline', '123\t456\n', '123456', true, false],
    ['a dashed lower-case backup code', 'ab3d-ef7h', 'AB3DEF7H', false, true],
    ['Arabic-Indic digits', '١٢٣ ٤٥٦', '123456', true, false],
    ['extended Arabic-Indic digits', '۱۲۳۴۵۶', '123456', true, false],
    ['a backup code half in Arabic-Indic digits', 'ab3d-٤٥٦٧', 'AB3D4567', false, true],
    ['five digits', '12345', '12345', false, false],
    ['seven digits', '1234567', '1234567', false, false],
    ['nine digits', '123456789', '123456789', false, false],
    ['seven A-Z0-9', 'AB3DEF7', 'AB3DEF7', false, false],
    ['nine A-Z0-9', 'AB3DEF7H9', 'AB3DEF7H9', false, false],
    ['a letter in an app code', '12345a', '12345A', false, false],
    ['a letter that widens when upper-cased', 'ß2345', 'SS2345', false, false],
    ['a dotless i, upper-cased to I', 'ı2345678', 'I2345678', false, true],
    ['full-width digits', '１２３４５６', '１２３４５６', false, false],
    ['an underscore', '123_456', '123_456', false, false],
    ['empty', '', '', false, false],
    ['only spaces and dashes', ' - ', '', false, false],
  ])('%s (%p)', (_label, typed, read, app, backup) => {
    it(`is sent as ${JSON.stringify(read)}`, () => {
      expect(normalizeMfaCode(typed)).toBe(read);
    });

    it(`is ${app ? '' : 'not '}an app code and ${backup ? '' : 'not '}a backup code`, () => {
      expect(isMfaAppCode(read)).toBe(app);
      expect(isMfaBackupCode(read)).toBe(backup);
      expect(isMfaCode(read)).toBe(app || backup);
    });

    it('is accepted unnormalised only when already in the server form', () => {
      const asTyped = typed === read && (app || backup);
      expect(isMfaCode(typed)).toBe(asTyped);
      expect(isMfaAppCode(typed)).toBe(typed === read && app);
      expect(isMfaBackupCode(typed)).toBe(typed === read && backup);
    });

    it('gets the same app-code verdict the web read without upper-casing', () => {
      expect(MFA_APP_CODE_PATTERN.test(formerWebAppReading(typed))).toBe(app);
    });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a six-digit number', 123456],
    ['an eight-digit number', 12345678],
    ['an array holding a code', ['123456']],
    ['an object that prints as a code', { toString: () => '123456' }],
  ])('%s is no code (the server checks @IsString first)', (_label, value) => {
    expect(isMfaAppCode(value)).toBe(false);
    expect(isMfaBackupCode(value)).toBe(false);
    expect(isMfaCode(value)).toBe(false);
  });

  it('the patterns read as the OpenAPI document states them', () => {
    expect(MFA_APP_CODE_PATTERN.source).toBe('^\\d{6}$');
    expect(MFA_BACKUP_CODE_PATTERN.source).toBe('^[A-Z0-9]{8}$');
    expect(MFA_CODE_PATTERN.source).toBe('^(?:\\d{6}|[A-Z0-9]{8})$');
  });

  it('the patterns keep no state between calls (no g or y flag)', () => {
    for (const pattern of [MFA_APP_CODE_PATTERN, MFA_BACKUP_CODE_PATTERN, MFA_CODE_PATTERN]) {
      expect(pattern.flags).toBe('');
    }
    expect([isMfaCode('123456'), isMfaCode('123456')]).toEqual([true, true]);
  });

  it('the lengths are the shapes the patterns accept', () => {
    expect(isMfaAppCode('1'.repeat(MFA_APP_CODE_LENGTH))).toBe(true);
    expect(isMfaAppCode('1'.repeat(MFA_APP_CODE_LENGTH + 1))).toBe(false);
    expect(isMfaBackupCode('A'.repeat(MFA_BACKUP_CODE_LENGTH))).toBe(true);
    expect(isMfaBackupCode('A'.repeat(MFA_BACKUP_CODE_LENGTH - 1))).toBe(false);
  });
});
