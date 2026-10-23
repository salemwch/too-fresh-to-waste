/**
 * PasswordStrengthIndicator - every line of copy it renders, in French and Arabic.
 *
 * `usePasswordRules` hands out copy as `{ key, values }` and the indicator
 * translates it where it renders, so the text follows a language switch. Two
 * regressions there pass type-check and the matrix snapshots alike:
 *
 * - translating `rule.label.key` without `rule.label.values`: the min-length
 *   rule and the "n of 5" progress label are plural-only keys, so without
 *   `count` the raw key path renders;
 * - a typo in one of the hook's `copy('...')` keys, which renders that path.
 *
 * Each case below renders the real hook and indicator and compares against the
 * locale file, and also asserts that no key path or `{{` reached the screen.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { PasswordStrengthIndicator } from '../PasswordStrengthIndicator';

import type { PasswordValidationContext } from '@/hooks/usePasswordRules';

/* The hooks barrel reaches react-redux, whose ESM build Jest does not
 * transform; mocked the way PasswordStrengthIndicator.matrix.test.tsx does. */
jest.mock('react-redux', () => {
  const useSelector = (selector: (s: unknown) => unknown) =>
    selector({ auth: { user: null, isAuthenticated: false, isLoading: false, error: null } });
  const useDispatch = () => jest.fn();
  useSelector.withTypes = () => useSelector;
  useDispatch.withTypes = () => useDispatch;
  return { useDispatch, useSelector };
});

type Bundle = typeof fr;
type Values = Readonly<Record<string, string | number>>;

const fill = (template: string, values: Values): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/gu, (_match, name: string) => String(values[name]));

/** The plural form i18next picks for `count`: the locale's category, else the base key. */
const pluralOf = (
  section: Readonly<Record<string, unknown>>,
  key: string,
  locale: string,
  count: number,
): string => {
  const form = new Intl.PluralRules(locale).select(count);
  const value = section[`${key}_${form}`] ?? section[key] ?? section[`${key}_other`];
  if (typeof value !== 'string') throw new Error(`no ${key} for ${locale}`);
  return fill(value, { count });
};

/** Mirrors the hook's policy: 12 characters minimum, at most 2 identical in a row. */
const MIN_LENGTH = 12;
const MAX_LENGTH = 128;
const MAX_REPEATING = 2;

/** Lower, upper and digit: 3 of the 5 basic rules, too short for the length rule. */
const THREE_OF_FIVE = 'abcD1';
/** All basic rules, 12 characters, entropy 78.6 bits: "good". */
const RULE_FLOOR = 'Trumpet7$sky';
/** All basic rules, 16 characters: "excellent". */
const STRONG = 'Qv7#mLp2$zRt9!Wx';
/** All basic rules, but four identical characters in a row. */
const REPEATING = 'Qv7#mLp2$zzzzRt9';

const renderIndicator = (
  password: string,
  extra: { dropdownMode?: boolean; context?: PasswordValidationContext } = {},
) =>
  render(
    <ThemeProvider>
      <PasswordStrengthIndicator
        password={password}
        enableHaptic={false}
        enableAnimations={false}
        autoHideWhenValid={false}
        testID='strength'
        {...(extra.dropdownMode === true ? { dropdownMode: true } : {})}
        {...(extra.context ? { context: extra.context } : {})}
      />
    </ThemeProvider>,
  );

/** No i18n key path and no unreplaced placeholder anywhere on screen. */
const expectNoRawCopy = () => {
  expect(screen.queryAllByText(/\{\{/u)).toHaveLength(0);
  expect(screen.queryAllByText(/\b(auth|validation)\.[a-zA-Z]/u)).toHaveLength(0);
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each([
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
] as const)('PasswordStrengthIndicator in %s', (locale, t) => {
  const rule = t.auth.passwordStrengthRule;

  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('names the 12-character rule with its count, in its plural form', () => {
    renderIndicator(THREE_OF_FIVE);

    expect(screen.getByText(pluralOf(rule, 'minLength', locale, MIN_LENGTH))).toBeTruthy();
    expectNoRawCopy();
  });

  it('reads the progress label as "3 of 5" in the language', () => {
    renderIndicator(THREE_OF_FIVE);

    expect(screen.getByText(pluralOf(t.auth, 'passwordRulesProgress', locale, 3))).toBeTruthy();
    expect(screen.getByText(t.auth.passwordStrength)).toBeTruthy();
  });

  it('labels each of the five basic rules from the locale file', () => {
    renderIndicator(THREE_OF_FIVE);

    expect(screen.getByText(t.auth.passwordRequirements)).toBeTruthy();
    for (const label of [rule.hasUppercase, rule.hasLowercase, rule.hasNumber, rule.hasSpecial]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it.each([
    [RULE_FLOOR, 'good'],
    [STRONG, 'excellent'],
  ] as const)('names the strength of %s once every rule is met (%s)', (password, level) => {
    renderIndicator(password);

    expect(screen.getByText(t.auth.passwordStrengthLevel[level])).toBeTruthy();
    expectNoRawCopy();
  });

  it('asks the user to start typing when the field is empty', () => {
    renderIndicator('');

    expect(screen.getByText(t.auth.passwordStrengthStartTyping)).toBeTruthy();
    expectNoRawCopy();
  });

  it('states the maximum length, with its number, past 128 characters', () => {
    renderIndicator(`${STRONG}${'x'.repeat(MAX_LENGTH)}`);

    expect(screen.getByText(fill(t.validation.passwordMax, { max: MAX_LENGTH }))).toBeTruthy();
    expectNoRawCopy();
  });

  it('explains the repeating rule with its count when it fails', () => {
    renderIndicator(REPEATING);

    expect(
      screen.getByText(
        pluralOf(t.auth.passwordStrengthRuleHint, 'noRepeating', locale, MAX_REPEATING),
      ),
    ).toBeTruthy();
    expectNoRawCopy();
  });

  it('explains the personal-information rule when the password contains the email name', () => {
    renderIndicator('Qv7#salemRt9!', { context: { email: 'salem@example.com' } });

    expect(screen.getByText(t.auth.passwordStrengthRuleHint.noPersonalInfo)).toBeTruthy();
    expectNoRawCopy();
  });

  it('labels the rules in the compact dropdown too, the personal-information one included', () => {
    renderIndicator(THREE_OF_FIVE, { dropdownMode: true });

    expect(screen.getByText(pluralOf(rule, 'minLength', locale, MIN_LENGTH))).toBeTruthy();
    expect(screen.getByText(rule.noPersonalInfo)).toBeTruthy();
    expectNoRawCopy();
  });
});
