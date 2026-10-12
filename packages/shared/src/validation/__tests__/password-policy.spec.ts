import {
  COMMON_PASSWORDS,
  PASSWORD_DIGIT_PATTERN,
  PASSWORD_ERROR_MESSAGES,
  PASSWORD_LOWERCASE_PATTERN,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MAX_REPEATING_CHARS,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MIN_SCORE,
  PASSWORD_POLICY,
  PASSWORD_SPECIAL_CHARS,
  PASSWORD_UPPERCASE_PATTERN,
  buildPasswordRegex,
  buildSpecialCharRegex,
  escapeRegexCharClass,
} from '../password-policy.constants';

/**
 * The password policy is the one rule set the backend DTOs (`@Matches`), the web
 * forms (`apps/web/src/lib/password-policy.ts`) and the mobile schemas all build
 * from. If it accepts something it should not, every client and the server
 * accept it together - there is no second line.
 *
 * The real contract, read from the code rather than the doc comment:
 *
 * - `buildPasswordRegex()` checks COMPOSITION ONLY: one lower, one upper, one
 *   ASCII digit, one special from `PASSWORD_SPECIAL_CHARS`, and nothing outside
 *   those classes. It does not check length. Every caller pairs it with a
 *   separate `PASSWORD_MIN_LENGTH` / `PASSWORD_MAX_LENGTH` check
 *   (`@MinLength`/`@MaxLength` in the DTOs, `password.length >=` on web), so
 *   the length boundaries are tested below through that same pairing.
 * - The regex has no `g`/`y` flag, so `.test()` keeps no `lastIndex` state and
 *   one instance can be reused safely.
 */

/** A password that satisfies every composition rule; used as the base for single-rule mutations. */
const VALID = 'Abcdefghij1@';

/**
 * Mirrors how every consumer applies the policy: length bounds from the
 * constants, then the composition regex. Kept identical to
 * `apps/web/src/lib/password-policy.ts` so the boundaries below are the ones a
 * user actually hits.
 */
function isPolicyCompliant(password: string): boolean {
  return (
    password.length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH &&
    buildPasswordRegex().test(password)
  );
}

/** Pads a compliant 4-char core to exactly `length` characters with lowercase letters. */
function compliantOfLength(length: number): string {
  return `Aa1@${'b'.repeat(length - 4)}`;
}

describe('escapeRegexCharClass', () => {
  describe.each([
    ['backslash', '\\', '\\\\'],
    ['closing bracket', ']', '\\]'],
    ['caret', '^', '\\^'],
    ['hyphen', '-', '\\-'],
    ['dollar', '$', '\\$'],
    ['asterisk', '*', '\\*'],
    ['question mark', '?', '\\?'],
    ['period', '.', '\\.'],
  ])('the %s', (_label, input, expected) => {
    it('is escaped with a single backslash', () => {
      expect(escapeRegexCharClass(input)).toBe(expected);
    });

    it('then matches only itself inside a character class', () => {
      const cls = new RegExp(`^[${escapeRegexCharClass(input)}]$`);

      expect(cls.test(input)).toBe(true);
      expect(cls.test('a')).toBe(false);
      expect(cls.test('\\')).toBe(input === '\\');
    });
  });

  it.each(['@', '!', '%', '&', 'a', 'Z', '0', '#', '[', ' '])(
    'leaves %p untouched because it is literal inside a class',
    ch => {
      expect(escapeRegexCharClass(ch)).toBe(ch);
    },
  );

  it('returns an empty string for an empty input', () => {
    expect(escapeRegexCharClass('')).toBe('');
  });

  it('escapes the backslash first, so a later escape is not itself re-escaped', () => {
    // If `\` were escaped after `]`, the `\` added for `]` would be doubled and
    // the bracket would close the class.
    expect(escapeRegexCharClass('\\]')).toBe('\\\\\\]');
  });

  it('escapes every occurrence, not only the first', () => {
    expect(escapeRegexCharClass('--$$')).toBe('\\-\\-\\$\\$');
  });

  it('stops a hyphen from forming a range', () => {
    // Unescaped, `[a-z]` would match every lowercase letter.
    const cls = new RegExp(`^[${escapeRegexCharClass('a-z')}]$`);

    expect(['a', '-', 'z'].every(c => cls.test(c))).toBe(true);
    expect(cls.test('m')).toBe(false);
  });

  it('stops a leading caret from negating the class', () => {
    // Unescaped, `[^a]` would match everything except `a`.
    const cls = new RegExp(`^[${escapeRegexCharClass('^a')}]$`);

    expect(cls.test('^')).toBe(true);
    expect(cls.test('a')).toBe(true);
    expect(cls.test('b')).toBe(false);
  });

  it('makes every printable ASCII character match exactly itself in a class', () => {
    // Exhaustive over the keyboard: whatever is added to PASSWORD_SPECIAL_CHARS
    // later, the class built from it matches that character and nothing else.
    const printable = Array.from({ length: 0x7e - 0x20 + 1 }, (_, i) =>
      String.fromCharCode(0x20 + i),
    );
    const mismatches = printable.filter(ch => {
      const cls = new RegExp(`^[${escapeRegexCharClass(ch)}]$`);
      const others = printable.filter(o => o !== ch && cls.test(o));
      return !cls.test(ch) || others.length > 0;
    });

    expect(mismatches).toEqual([]);
  });
});

describe('buildPasswordRegex', () => {
  it('accepts a password that meets every composition rule', () => {
    expect(buildPasswordRegex().test(VALID)).toBe(true);
  });

  it.each(PASSWORD_SPECIAL_CHARS.split(''))('accepts %p as the only special character', special => {
    expect(buildPasswordRegex().test(`Abcdefghij1${special}`)).toBe(true);
  });

  it('accepts a password built entirely from the allowed alphabet', () => {
    expect(buildPasswordRegex().test(`AZaz09${PASSWORD_SPECIAL_CHARS}`)).toBe(true);
  });

  describe('rejects a password missing exactly one required class', () => {
    it.each([
      ['an uppercase letter', 'abcdefghij1@'],
      ['a lowercase letter', 'ABCDEFGHIJ1@'],
      ['a digit', 'Abcdefghijk@'],
      ['a special character', 'Abcdefghijk1'],
    ])('missing %s', (_label, password) => {
      expect(buildPasswordRegex().test(password)).toBe(false);
    });
  });

  describe('rejects any character outside the allowed alphabet', () => {
    // Each case is VALID plus one foreign character, so the only reason to
    // reject is the foreign character itself.
    it.each([
      ['hash', '#'],
      ['underscore', '_'],
      ['hyphen', '-'],
      ['plus', '+'],
      ['slash', '/'],
      ['backslash', '\\'],
      ['caret', '^'],
      ['parenthesis', '('],
      ['square bracket', ']'],
      ['quote', "'"],
      ['double quote', '"'],
      ['comma', ','],
      ['space', ' '],
      ['tab', '\t'],
      ['newline', '\n'],
      ['non-breaking space', ' '],
      ['accented Latin letter', 'é'],
      ['German sharp s', 'ß'],
      ['Arabic letter', 'ب'],
      ['Arabic-Indic digit', '٣'],
      ['full-width digit', '１'],
      ['Cyrillic look-alike A', 'А'],
      ['emoji', '😀'],
      ['zero-width space', '​'],
      ['NUL', '\u0000'],
    ])('a %s', (_label, foreign) => {
      expect(buildPasswordRegex().test(VALID + foreign)).toBe(false);
      expect(buildPasswordRegex().test(foreign + VALID)).toBe(false);
    });
  });

  it('counts an Arabic-Indic digit as neither a digit nor allowed', () => {
    // `\d` without the `u` flag is ASCII-only. A user typing on an Arabic
    // keyboard must switch to Latin digits; this pins that it is a rejection,
    // not a silent pass of the digit rule.
    expect(buildPasswordRegex().test('Abcdefghij٣@')).toBe(false);
  });

  it('does not let a newline split the input into two "lines" that each pass', () => {
    // No `m` flag: `^`/`$` anchor the whole string.
    expect(buildPasswordRegex().test(`${VALID}\n${VALID}`)).toBe(false);
  });

  it('rejects the empty string', () => {
    expect(buildPasswordRegex().test('')).toBe(false);
  });

  it("checks composition only - length is the caller's job", () => {
    // A 4-char string and a (MAX+1)-char string both pass the regex. This is
    // the contract the DTOs rely on by pairing @Matches with @MinLength /
    // @MaxLength; a caller using the regex alone would accept "Aa1@".
    expect(buildPasswordRegex().test('Aa1@')).toBe(true);
    expect(buildPasswordRegex().test(compliantOfLength(PASSWORD_MAX_LENGTH + 1))).toBe(true);
  });

  it('gives the same answer on repeated calls with one instance (no lastIndex state)', () => {
    const regex = buildPasswordRegex();

    expect([regex.test(VALID), regex.test(VALID), regex.test(VALID)]).toEqual([true, true, true]);
    expect(regex.global).toBe(false);
    expect(regex.sticky).toBe(false);
  });

  it('returns a fresh instance on each call so callers cannot share mutable state', () => {
    expect(buildPasswordRegex()).not.toBe(buildPasswordRegex());
    expect(buildPasswordRegex().source).toBe(buildPasswordRegex().source);
  });

  it('rejects a megabyte of input in linear time (no catastrophic backtracking)', () => {
    // class-validator runs @Matches even when @MaxLength has already failed, so
    // the regex sees the raw request body. Each input is one character short of
    // passing, which forces every lookahead to scan to the end.
    const inputs = [
      `${'a'.repeat(1_000_000)}A1`, // no special
      `${'A'.repeat(1_000_000)}1@`, // no lowercase
      `${VALID}${'a'.repeat(1_000_000)}#`, // forbidden char at the very end
    ];
    const started = Date.now();
    const results = inputs.map(input => buildPasswordRegex().test(input));

    expect(results).toEqual([false, false, false]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('length bounds, applied the way every caller applies them', () => {
  it.each([
    ['MIN - 1', PASSWORD_MIN_LENGTH - 1, false],
    ['exactly MIN', PASSWORD_MIN_LENGTH, true],
    ['MIN + 1', PASSWORD_MIN_LENGTH + 1, true],
    ['MAX - 1', PASSWORD_MAX_LENGTH - 1, true],
    ['exactly MAX', PASSWORD_MAX_LENGTH, true],
    ['MAX + 1', PASSWORD_MAX_LENGTH + 1, false],
  ])('%s (%d characters) -> compliant: %s', (_label, length, expected) => {
    const password = compliantOfLength(length);

    expect(password).toHaveLength(length);
    // Composition alone is satisfied at every length, so the outcome is decided
    // by the length bound and nothing else.
    expect(buildPasswordRegex().test(password)).toBe(true);
    expect(isPolicyCompliant(password)).toBe(expected);
  });

  it('keeps MIN below MAX and both positive', () => {
    expect(PASSWORD_MIN_LENGTH).toBeGreaterThan(0);
    expect(PASSWORD_MIN_LENGTH).toBeLessThan(PASSWORD_MAX_LENGTH);
  });
});

describe('buildSpecialCharRegex', () => {
  it.each(PASSWORD_SPECIAL_CHARS.split(''))('matches the allowed special %p', special => {
    expect(buildSpecialCharRegex().test(special)).toBe(true);
  });

  it.each(['#', '-', '_', '^', ']', '\\', ' ', 'a', 'Z', '0', 'é'])(
    'does not match %p, which is outside the allowed set',
    ch => {
      expect(buildSpecialCharRegex().test(ch)).toBe(false);
    },
  );

  it('finds a special anywhere in the string (unanchored)', () => {
    expect(buildSpecialCharRegex().test('abc!def')).toBe(true);
    expect(buildSpecialCharRegex().test('abcdef')).toBe(false);
  });

  it('agrees with the special-character lookahead in buildPasswordRegex', () => {
    // PasswordPolicyService reports NO_SPECIAL from this regex while the DTO
    // rejects through buildPasswordRegex; they must draw the same line, or the
    // user is told the wrong reason.
    const candidates = Array.from({ length: 0x7e - 0x20 + 1 }, (_, i) =>
      String.fromCharCode(0x20 + i),
    );
    const disagreements = candidates.filter(
      ch => buildSpecialCharRegex().test(ch) !== buildPasswordRegex().test(`Abcdefghij1${ch}`),
    );

    expect(disagreements).toEqual([]);
  });
});

describe('policy constants stay consistent with each other', () => {
  it('PASSWORD_POLICY carries the same values as the individual constants', () => {
    expect(PASSWORD_POLICY).toMatchObject({
      minLength: PASSWORD_MIN_LENGTH,
      maxLength: PASSWORD_MAX_LENGTH,
      specialCharacters: PASSWORD_SPECIAL_CHARS,
      minScore: PASSWORD_MIN_SCORE,
      maxRepeatingChars: PASSWORD_MAX_REPEATING_CHARS,
    });
  });

  it('PASSWORD_POLICY requires every class that buildPasswordRegex enforces', () => {
    // The flags are what the backend reports; the regex is what it enforces.
    // A flag set to false here while the regex still demands the class would
    // tell the user one thing and do another.
    expect(PASSWORD_POLICY.requireUppercase).toBe(true);
    expect(PASSWORD_POLICY.requireLowercase).toBe(true);
    expect(PASSWORD_POLICY.requireNumbers).toBe(true);
    expect(PASSWORD_POLICY.requireSpecialChars).toBe(true);
  });

  it('the exported class patterns describe the same classes the regex uses', () => {
    const upper = new RegExp(PASSWORD_UPPERCASE_PATTERN);
    const lower = new RegExp(PASSWORD_LOWERCASE_PATTERN);
    const digit = new RegExp(PASSWORD_DIGIT_PATTERN);

    expect([upper.test('A'), upper.test('a'), upper.test('É')]).toEqual([true, false, false]);
    expect([lower.test('a'), lower.test('A'), lower.test('é')]).toEqual([true, false, false]);
    expect([digit.test('0'), digit.test('9'), digit.test('٣')]).toEqual([true, true, false]);
  });

  it('PASSWORD_SPECIAL_CHARS has no duplicates and no whitespace', () => {
    const chars = PASSWORD_SPECIAL_CHARS.split('');

    expect(new Set(chars).size).toBe(chars.length);
    expect(PASSWORD_SPECIAL_CHARS).not.toMatch(/\s/);
  });

  describe('error messages quote the numbers that are actually enforced', () => {
    it('TOO_SHORT states PASSWORD_MIN_LENGTH', () => {
      // TOO_SHORT is a hand-written literal, not a template. If MIN_LENGTH
      // changes and the message does not, users are told the wrong minimum.
      expect(PASSWORD_ERROR_MESSAGES.TOO_SHORT).toContain(`at least ${PASSWORD_MIN_LENGTH} `);
      expect(PASSWORD_ERROR_MESSAGES.TOO_SHORT.match(/\d+/g)).toEqual([
        String(PASSWORD_MIN_LENGTH),
      ]);
    });

    it('TOO_LONG states PASSWORD_MAX_LENGTH', () => {
      expect(PASSWORD_ERROR_MESSAGES.TOO_LONG.match(/\d+/g)).toEqual([String(PASSWORD_MAX_LENGTH)]);
    });

    it('NO_SPECIAL lists exactly PASSWORD_SPECIAL_CHARS', () => {
      expect(PASSWORD_ERROR_MESSAGES.NO_SPECIAL).toContain(`(${PASSWORD_SPECIAL_CHARS})`);
    });

    it('TOO_MANY_REPEATING states PASSWORD_MAX_REPEATING_CHARS', () => {
      expect(PASSWORD_ERROR_MESSAGES.TOO_MANY_REPEATING.match(/\d+/g)).toEqual([
        String(PASSWORD_MAX_REPEATING_CHARS),
      ]);
    });

    it.each(Object.entries(PASSWORD_ERROR_MESSAGES))('%s is a non-empty sentence', (_k, msg) => {
      expect(msg.trim()).toBe(msg);
      expect(msg.length).toBeGreaterThan(0);
    });
  });
});

describe('COMMON_PASSWORDS', () => {
  // PasswordPolicyService checks `commonPasswords.has(password.toLowerCase())`,
  // so an entry that is not already lower-case and trimmed can never match.
  it.each([...COMMON_PASSWORDS])('%p is stored lower-case and trimmed', entry => {
    expect(entry).toBe(entry.toLowerCase().trim());
    expect(entry.length).toBeGreaterThan(0);
  });

  it('has no duplicates', () => {
    expect(new Set(COMMON_PASSWORDS).size).toBe(COMMON_PASSWORDS.length);
  });

  it('contains no entry that would also pass the composition rules', () => {
    // Recorded as a fact about the list, not a requirement: because the lookup
    // is an exact (case-folded) match and every entry lacks an uppercase letter
    // after folding, no password that passes buildPasswordRegex can ever hit
    // this list. "Password123!" folds to "password123!", which is not listed.
    const passing = COMMON_PASSWORDS.filter(p => buildPasswordRegex().test(p));

    expect(passing).toEqual([]);
  });
});
