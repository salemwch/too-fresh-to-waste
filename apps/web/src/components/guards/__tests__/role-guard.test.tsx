/**
 * RoleGuard sends a signed-in user whose role has no access home, in the
 * page's language. It built the path by hand (`/${locale}`) through
 * `next/navigation`; it now goes through the locale-aware router (web rule 2),
 * so this holds what the browser is finally handed.
 */
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { UserRole } from '@foodwaste/shared';

import { useAuthStore } from '@/lib/auth';
import ar from '@/messages/ar.json';

import { RoleGuard } from '../role-guard';

const replace = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/ar/admin/dashboard',
}));

const renderGuard = () =>
  render(
    <NextIntlClientProvider locale='ar' messages={ar}>
      <RoleGuard allowedRoles={[UserRole.ADMIN]}>
        <p>protected</p>
      </RoleGuard>
    </NextIntlClientProvider>,
  );

const signedInAs = (role: UserRole) =>
  useAuthStore.setState({
    user: { role } as never,
    isAuthenticated: true,
    isLoading: false,
  });

beforeEach(() => replace.mockReset());

it('sends a role without access home, keeping the language', () => {
  signedInAs(UserRole.MERCHANT);
  const { queryByText } = renderGuard();

  expect(replace).toHaveBeenCalledWith('/ar');
  expect(queryByText('protected')).toBeNull();
});

it('lets a role with access through, and redirects nobody', () => {
  signedInAs(UserRole.ADMIN);
  const { queryByText } = renderGuard();

  expect(queryByText('protected')).not.toBeNull();
  expect(replace).not.toHaveBeenCalled();
});

it('waits while the session is being checked', () => {
  useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: true });
  renderGuard();

  expect(replace).not.toHaveBeenCalled();
});
