/**
 * AuthGuard owns the redirect to sign-in for protected pages.
 *
 * The API client no longer navigates when a session ends (it bounced every
 * anonymous homepage visitor to /login, 2026-10-15); it only clears the store.
 * So this guard is now the one thing that sends a user on a protected page to
 * sign in, and these tests hold each case: a session that ended, a disabled
 * account, and a user-initiated sign-out, whose handler navigates itself.
 */
import { act, render } from '@testing-library/react';

import { useAuthStore } from '@/lib/auth';

import { AuthGuard } from '../auth-guard';

const replace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/fr/merchant/dashboard',
}));

jest.mock('next-intl', () => ({ useLocale: () => 'fr' }));

const renderGuard = () =>
  render(
    <AuthGuard>
      <p>protected</p>
    </AuthGuard>,
  );

beforeEach(() => {
  replace.mockReset();
  useAuthStore.setState({
    user: null,
    isAuthenticated: true,
    isLoading: false,
    isLoggingOut: false,
    sessionEndReason: null,
  });
});

it('sends someone whose session ended to sign in, and back here after', () => {
  useAuthStore.getState().endSession('expired');
  const { queryByText } = renderGuard();

  expect(replace).toHaveBeenCalledWith(
    `/fr/login?callbackUrl=${encodeURIComponent('/fr/merchant/dashboard')}&reason=expired`,
  );
  expect(queryByText('protected')).toBeNull();
});

it.each(['expired', 'suspended'] as const)('tells the login page why: %s', reason => {
  useAuthStore.getState().endSession(reason);
  renderGuard();

  expect(replace).toHaveBeenCalledWith(expect.stringContaining(`&reason=${reason}`));
});

it('stands aside during a sign-out the user asked for: its handler navigates', () => {
  useAuthStore.getState().logout();
  renderGuard();

  expect(replace).not.toHaveBeenCalled();
});

it('renders the page for a signed-in user and redirects nobody', () => {
  const { getByText } = renderGuard();

  expect(getByText('protected')).toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});

it('waits while the session is still being checked', () => {
  useAuthStore.setState({ isAuthenticated: false, isLoading: true });
  const { queryByText } = renderGuard();

  expect(replace).not.toHaveBeenCalled();
  expect(queryByText('protected')).toBeNull();
});

it('redirects a page already on screen when its session ends there', () => {
  // How it happens in production: the 13-minute refresh or a 401 retry is
  // refused while the dashboard is open. The guard must be subscribed.
  const { queryByText } = renderGuard();
  expect(queryByText('protected')).not.toBeNull();

  act(() => useAuthStore.getState().endSession('expired'));

  expect(replace).toHaveBeenCalledWith(expect.stringContaining('/fr/login?callbackUrl='));
  expect(queryByText('protected')).toBeNull();
});

it('a session refused mid sign-out leaves the sign-out in charge of navigating', () => {
  // POST /auth/logout cleared the cookies; a request then gets 401 and its
  // refresh 400 before the logout handler's navigation unloads the page.
  useAuthStore.getState().logout();
  act(() => useAuthStore.getState().endSession('expired'));
  renderGuard();

  expect(useAuthStore.getState().isLoggingOut).toBe(true);
  expect(replace).not.toHaveBeenCalled();
});

it('patching the user never signs an ended session back in', () => {
  useAuthStore.getState().endSession('expired');
  useAuthStore.getState().patchUser({ leaderboardAnonymous: true });

  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  expect(useAuthStore.getState().user).toBeNull();
});
