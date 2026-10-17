/**
 * PasswordRuleChips - the sign-up password requirements (DESIGN.md §19-E40).
 *
 * What must hold, whatever the styling:
 * - the five rules are on screen before the first keystroke;
 * - each one ticks exactly when usePasswordRules says it is met;
 * - the "must not" rules appear only once broken;
 * - validity reported to the screen is usePasswordRules' own `isValid`, so the
 *   submit gate cannot drift from the backend policy the hook mirrors;
 * - no strength word: the owner removed "Fair".
 */

import { renderHook, render } from '@testing-library/react-native';
import React from 'react';

import { usePasswordRules } from '@/hooks/usePasswordRules';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import ar from '@/i18n/locales/ar.json';

import { ThemeProvider } from '../../../../providers';
import { BASIC_RULE_IDS, PasswordRuleChips, levelFor } from '../PasswordRuleChips';

const ID = 'rules';
const context = { email: 'salma.ben@example.com', firstName: 'Salma', lastName: 'Ben Ali' };

const renderChips = (password: string, onValidityChange = jest.fn()) => ({
  onValidityChange,
  view: render(
    <ThemeProvider defaultTheme='light'>
      <PasswordRuleChips
        password={password}
        context={context}
        onValidityChange={onValidityChange}
        testID={ID}
      />
    </ThemeProvider>,
  ),
});

const chipText = (view: ReturnType<typeof render>, id: string): string => {
  const node = view.getByTestId(`${ID}-${id}`);
  const texts = node.findAll(n => typeof n.props['children'] === 'string');
  return texts.map(n => n.props['children'] as string).join('');
};

describe('PasswordRuleChips', () => {
  it('shows all five rules before anything is typed, none ticked', () => {
    const { view } = renderChips('');

    for (const id of BASIC_RULE_IDS) {
      expect(view.getByTestId(`${ID}-${id}`)).toBeTruthy();
      expect(chipText(view, id)).not.toMatch(/^✓/);
    }
  });

  it.each([
    ['nothing typed', '', []],
    ['lower case only', 'abc', ['hasLowercase']],
    ['three rules', 'Fresh2026', ['hasUppercase', 'hasLowercase', 'hasNumber']],
    ['four rules', 'Fresh2026food', ['minLength', 'hasUppercase', 'hasLowercase', 'hasNumber']],
    ['all five', 'Fresh2026food!', [...BASIC_RULE_IDS]],
  ])('ticks exactly the rules met: %s', (_label, password, met) => {
    const { view } = renderChips(password);

    for (const id of BASIC_RULE_IDS) {
      const ticked = chipText(view, id).startsWith('✓');
      expect([id, ticked]).toEqual([id, (met as readonly string[]).includes(id)]);
    }
  });

  it('fills the bar one step per level and leaves it empty before typing', () => {
    const filled = (password: string) => {
      const { view } = renderChips(password);
      const bar = view.getByTestId(`${ID}-bar`);
      return bar.props['accessibilityValue'].now as number;
    };
    expect(filled('')).toBe(0);
    expect(filled('Fresh2026food!')).toBe(5);
  });

  it.each([
    [false, 0, 0],
    [true, 0, 1],
    [true, 2, 1],
    [true, 3, 2],
    [true, 4, 3],
    [true, 5, 4],
  ])('maps typed=%s with %i rules met to bar level %i', (typed, met, level) => {
    expect(levelFor(typed, met)).toBe(level);
  });

  it('shows no strength word', () => {
    const { view } = renderChips('Fresh2026');

    for (const word of ['Fair', 'Weak', 'Good', 'Strong', 'Excellent', 'Very Weak']) {
      expect(view.queryByText(word)).toBeNull();
    }
  });

  it('shows the "not your name or email" rule only once the password contains one', () => {
    expect(renderChips('Fresh2026food!').view.queryByTestId(`${ID}-noPersonalInfo`)).toBeNull();
    expect(renderChips('Salma2026food!').view.getByTestId(`${ID}-noPersonalInfo`)).toBeTruthy();
  });

  it('shows the repeated-characters rule only once it is broken', () => {
    expect(renderChips('Fresh2026food!').view.queryByTestId(`${ID}-noRepeating`)).toBeNull();
    expect(renderChips('Freshhh2026food!').view.getByTestId(`${ID}-noRepeating`)).toBeTruthy();
  });

  it.each(['', 'Fresh2026', 'Fresh2026food!', 'Salma2026food!', 'Freshhh2026food!'])(
    'reports the same validity as usePasswordRules for "%s"',
    password => {
      const { result } = renderHook(() => usePasswordRules(password, context));
      const { onValidityChange } = renderChips(password);

      expect(onValidityChange).toHaveBeenLastCalledWith(result.current.isValid);
    },
  );

  it('calls a password with a name in it invalid even with all five rules met', () => {
    const { onValidityChange } = renderChips('Salma2026food!');
    expect(onValidityChange).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ])('has every chip label translated in %s', (_lang, bundle) => {
    const rules = (bundle as { auth: { passwordRule: Record<string, string> } }).auth.passwordRule;
    for (const id of [...BASIC_RULE_IDS, 'noRepeating', 'noPersonalInfo']) {
      expect(typeof rules[id]).toBe('string');
      expect(rules[id]?.length).toBeGreaterThan(0);
    }
  });
});
