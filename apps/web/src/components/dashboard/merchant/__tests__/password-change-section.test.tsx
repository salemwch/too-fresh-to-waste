/**
 * The merchant password change is offered only to accounts that have a
 * password. A Google / Facebook / Apple account has none (the server refuses
 * `updatePassword` for it), so it gets a notice naming its provider instead.
 */
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../messages/ar.json';
import en from '../../../../messages/en.json';
import fr from '../../../../messages/fr.json';
import { PasswordChangeSection } from '../password-change-section';

jest.mock('@/services/user.service', () => ({ userService: { changePassword: jest.fn() } }));

type ProfileState = { data?: { authProvider?: string }; isLoading: boolean };
let profileState: ProfileState;
jest.mock('@/hooks/use-settings', () => ({ useProfile: () => profileState }));

const MESSAGES = { en, fr, ar } as const;

function renderSection(locale: keyof typeof MESSAGES = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <PasswordChangeSection />
    </NextIntlClientProvider>,
  );
}

const passwordField = () => document.getElementById('currentPassword');

describe.each([
  ['google', 'Google'],
  ['facebook', 'Facebook'],
  ['apple', 'Apple'],
])('a %s account', (authProvider, brand) => {
  it('gets the notice naming its provider, and no password form', () => {
    profileState = { data: { authProvider }, isLoading: false };
    renderSection();

    expect(
      screen.getByText(en.dashboard.signInMethod.noPassword.replace('{provider}', brand)),
    ).toBeInTheDocument();
    expect(passwordField()).toBeNull();
  });
});

it('a password account gets the form', () => {
  profileState = { data: { authProvider: 'local' }, isLoading: false };
  renderSection();

  expect(passwordField()).not.toBeNull();
  expect(screen.queryByText(/You sign in with/)).toBeNull();
});

it('an account stored before authProvider existed is a password account', () => {
  // GET /users/profile reads with .lean(), so the schema default never fills it.
  profileState = { data: {}, isLoading: false };
  renderSection();

  expect(passwordField()).not.toBeNull();
});

it('shows neither the form nor the notice while the profile loads', () => {
  profileState = { isLoading: true };
  renderSection();

  expect(passwordField()).toBeNull();
  expect(screen.queryByText(/You sign in with/)).toBeNull();
});

it('falls back to the form when the profile cannot be read (the server still refuses a social account)', () => {
  profileState = { isLoading: false };
  renderSection();

  expect(passwordField()).not.toBeNull();
});

it.each(['fr', 'ar'] as const)('names the provider in %s', locale => {
  profileState = { data: { authProvider: 'google' }, isLoading: false };
  renderSection(locale);

  expect(
    screen.getByText(
      MESSAGES[locale].dashboard.signInMethod.noPassword.replace('{provider}', 'Google'),
    ),
  ).toBeInTheDocument();
});
