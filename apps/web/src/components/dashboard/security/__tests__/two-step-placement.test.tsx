/**
 * The two-step section is on every page where a dashboard account manages its
 * own security: the admin security page and the merchant settings' security
 * tab (the merchant security page is asserted in `password-toggles.test.tsx`).
 * Removing it from either page would leave that account no way to turn
 * two-step on or off.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import AdminSecurityPage from '@/app/[locale]/(admin)/admin/security/page';
import { SettingsPage } from '@/components/dashboard/merchant/settings/settings-page';
import en from '@/messages/en.json';

// Covered by its own suite (two-step-section.test.tsx); here only its place on each page.
jest.mock('@/components/dashboard/security/two-step-section', () => ({
  TwoStepSection: () => <section aria-label='two-step verification' />,
}));

const idleMutation = { mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false };
const emptyQuery = { data: undefined, isLoading: false, isRefetchError: false };

jest.mock('@/hooks/use-admin', () => ({
  useSecurityStats: () => emptyQuery,
  useLockedAccounts: () => emptyQuery,
  useFailedLoginAttempts: () => emptyQuery,
  useUnlockAccount: () => idleMutation,
  useClearIpBlocks: () => idleMutation,
}));
jest.mock('@/hooks/use-settings', () => ({
  useProfile: () => ({ data: { authProvider: 'local', email: 'm@example.com' }, isLoading: false }),
  useSessions: () => emptyQuery,
  useUpdateProfile: () => idleMutation,
  useUploadProfileImage: () => idleMutation,
  useChangePassword: () => idleMutation,
  useTerminateSession: () => idleMutation,
  useLogoutAll: () => idleMutation,
  useDeleteAccount: () => idleMutation,
  useSignOutPending: () => false,
}));

const withMessages = (page: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      {page}
    </NextIntlClientProvider>,
  );

it('the admin security page carries the two-step section under "your account"', () => {
  withMessages(<AdminSecurityPage />);
  expect(screen.getByRole('heading', { name: en.adminSecurity.yourAccount })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'two-step verification' })).toBeInTheDocument();
});

it("the merchant settings' security tab carries the two-step section", () => {
  withMessages(<SettingsPage />);
  expect(screen.queryByRole('region', { name: 'two-step verification' })).toBeNull();
  // Radix tabs switch on mouse down.
  fireEvent.mouseDown(screen.getByRole('tab', { name: en.dashboard.settings.tabs.security }));
  expect(screen.getByRole('region', { name: 'two-step verification' })).toBeInTheDocument();
});
