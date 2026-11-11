/**
 * The merchant change-password form's three show / hide buttons are the
 * shared `PasswordVisibilityToggle`: in the Tab order (they were
 * `tabIndex={-1}`, out of a keyboard user's reach), named in the page
 * language (they said "Show password" in English in every locale), and
 * pressed when the password shows.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../../../messages/ar.json';
import en from '../../../../../../messages/en.json';
import MerchantSecurityPage from '../page';

jest.mock('@/services/user.service', () => ({ userService: { changePassword: jest.fn() } }));
// A password account: the form shows (social accounts: password-change-section.test.tsx).
jest.mock('@/hooks/use-settings', () => ({
  useProfile: () => ({ data: { authProvider: 'local' }, isLoading: false }),
}));
// Covered by its own suite (two-step-section.test.tsx); here only its place on the page.
jest.mock('@/components/dashboard/security/two-step-section', () => ({
  TwoStepSection: () => <section aria-label='two-step verification' />,
}));

function renderPage(locale: 'en' | 'ar' = 'en') {
  const messages = locale === 'ar' ? ar : en;
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <MerchantSecurityPage />
    </NextIntlClientProvider>,
  );
}

it('each field has a reachable, pressed-state toggle that reveals only its own field', () => {
  renderPage();
  const toggles = screen.getAllByRole('button', { name: en.common.showPassword });
  expect(toggles).toHaveLength(3);
  const fields = ['currentPassword', 'newPassword', 'confirmPassword'].map(
    id => document.getElementById(id) as HTMLInputElement,
  );

  toggles.forEach((toggle, i) => {
    expect(toggle).not.toHaveAttribute('tabindex');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute('aria-controls', fields[i]?.id);
  });

  fireEvent.click(toggles[1] as HTMLElement);
  expect(toggles[1]).toHaveAttribute('aria-pressed', 'true');
  expect(fields.map(f => f.type)).toEqual(['password', 'text', 'password']);
});

it('the toggles are named in the page language', () => {
  renderPage('ar');
  expect(screen.getAllByRole('button', { name: ar.common.showPassword })).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Show password' })).toBeNull();
});

it('the security page carries the two-step verification section', () => {
  renderPage();
  expect(screen.getByRole('region', { name: 'two-step verification' })).toBeInTheDocument();
});
