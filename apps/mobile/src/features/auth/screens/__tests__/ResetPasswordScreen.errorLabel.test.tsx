/**
 * ResetPasswordScreen - what a screen reader says for the error banner.
 *
 * The banner is one accessible element with role "alert", so TalkBack reads its
 * label instead of the text inside it. The label is
 * `t('resetPassword.a11yError', { message })`; drop `message` and a French user
 * hears "Erreur : {{message}}" (or just "Erreur :") instead of what went wrong,
 * while the visible text stays correct and nothing else fails.
 *
 * Driven two ways: the link arriving without a token (the screen's own copy),
 * and a reset the server refuses with a message of its own.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { ResetPasswordScreen } from '../ResetPasswordScreen';

const mockConfirmPasswordReset = jest.fn();
jest.mock('../../services/authService', () => ({
  authService: {
    confirmPasswordReset: (...args: unknown[]) => mockConfirmPasswordReset(...args),
  },
}));

/*
 * The strength rules have their own suite. Stubbed to report the password as
 * valid, which is what unlocks the submit button on a real device.
 */
jest.mock('@/design-system/components/molecules', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    PasswordStrengthIndicator: ({
      onValidityChange,
    }: {
      onValidityChange?: (valid: boolean) => void;
    }) => {
      mockReact.useEffect(() => {
        onValidityChange?.(true);
      }, [onValidityChange]);
      return null;
    },
  };
});

// Silences the screen's logs; nothing here asserts on them.
jest.mock('@/utils/logger', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/utils/logger'),
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

type Bundle = typeof fr;

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/gu, (_match, name: string) => String(values[name]));

const renderScreen = (params: { email?: string; token: string }) =>
  render(
    <ThemeProvider defaultTheme='light'>
      <ResetPasswordScreen
        {...({
          navigation: { navigate: jest.fn(), reset: jest.fn() },
          route: { params },
        } as unknown as React.ComponentProps<typeof ResetPasswordScreen>)}
      />
    </ThemeProvider>,
  );

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each([
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
] as const)('the reset error banner in %s', (locale, t) => {
  beforeEach(async () => {
    mockConfirmPasswordReset.mockReset();
    await i18n.changeLanguage(locale);
  });

  it('reads out why a link without a token cannot be used', () => {
    renderScreen({ token: '' });

    // The visible text, so the label below is checked against the same error.
    expect(screen.getByText(t.resetPassword.invalidLink)).toBeTruthy();

    const banner = screen.getByLabelText(
      fill(t.resetPassword.a11yError, { message: t.resetPassword.invalidLink }),
    );
    expect(banner.props['accessibilityRole']).toBe('alert');
    expect(screen.queryAllByLabelText(/\{\{/u)).toHaveLength(0);
  });

  it('reads out the message the server sent when it refuses the reset', async () => {
    const serverMessage = locale === 'fr' ? 'Réinitialisation refusée.' : 'تم رفض إعادة التعيين.';
    mockConfirmPasswordReset.mockRejectedValue(new Error(serverMessage));
    renderScreen({ email: 'salem@example.com', token: 'tok-123' });

    fireEvent.changeText(screen.getByTestId('reset-password-new-input'), 'Trumpet7$sky');
    await act(async () => {
      fireEvent.press(screen.getByTestId('reset-password-submit-button'));
    });

    expect(mockConfirmPasswordReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText(serverMessage)).toBeTruthy();
    expect(
      screen.getByLabelText(fill(t.resetPassword.a11yError, { message: serverMessage })).props[
        'accessibilityRole'
      ],
    ).toBe('alert');
  });
});
