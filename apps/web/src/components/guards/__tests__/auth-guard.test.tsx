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
import { NextIntlClientProvider } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import fr from '@/messages/fr.json';

import { AuthGuard } from '../auth-guard';

const replace = jest.fn();

// The browser's router, under the locale-aware one the guard uses: what it is
// handed is where the page really goes, language prefix included.
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/fr/merchant/dashboard',
}));

const PANEL = fr.common.sessionUnreachable;

const renderGuard = () =>
  render(
    <NextIntlClientProvider locale='fr' messages={fr}>
      <AuthGuard>
        <p>protected</p>
      </AuthGuard>
    </NextIntlClientProvider>,
  );

beforeAll(() => {
  // The page the session ended on, as the browser has it.
  window.history.pushState({}, '', '/fr/merchant/dashboard');
});

beforeEach(() => {
  replace.mockReset();
  useAuthStore.setState({
    user: null,
    isAuthenticated: true,
    isLoading: false,
    isLoggingOut: false,
    sessionEndReason: null,
    isUnreachable: false,
    sessionCheckRequest: 0,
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

describe('when the session check cannot reach the server', () => {
  // The backend is down. Before: the guard took "could not check" for "signed
  // out" and sent the page to /login, where the edge middleware (holding a
  // valid access cookie) sent it straight back, round and round.
  const unreachable = () =>
    useAuthStore.setState({ isAuthenticated: false, isLoading: false, isUnreachable: true });
  const requests = () => useAuthStore.getState().sessionCheckRequest;

  afterEach(() => jest.useRealTimers());

  it('shows a retry panel: no redirect, and not the page', () => {
    unreachable();
    const { getByRole, queryByText } = renderGuard();

    expect(getByRole('alert')).toHaveTextContent(PANEL.title);
    expect(replace).not.toHaveBeenCalled();
    expect(queryByText('protected')).toBeNull();
  });

  it('checks again on demand', () => {
    unreachable();
    const { getByRole } = renderGuard();

    act(() => getByRole('button', { name: PANEL.retry }).click());

    expect(requests()).toBe(1);
  });

  it('checks again by itself, backing off: 2s, then 4s', () => {
    jest.useFakeTimers();
    unreachable();
    renderGuard();

    act(() => jest.advanceTimersByTime(1999));
    expect(requests()).toBe(0);
    act(() => jest.advanceTimersByTime(1));
    expect(requests()).toBe(1);
    act(() => jest.advanceTimersByTime(3999));
    expect(requests()).toBe(1);
    act(() => jest.advanceTimersByTime(1));
    expect(requests()).toBe(2);
  });

  it('never checks faster than every 30 seconds, however long the outage', () => {
    jest.useFakeTimers();
    unreachable();
    renderGuard();

    // 2 + 4 + 8 + 16 seconds of backoff, then a steady 30. One act per step:
    // each next timer is scheduled by the render the previous one caused.
    for (const step of [2000, 4000, 8000, 16_000]) {
      act(() => jest.advanceTimersByTime(step));
    }
    const afterBackoff = requests();
    expect(afterBackoff).toBe(4);
    act(() => jest.advanceTimersByTime(29_999));
    expect(requests()).toBe(afterBackoff);
    act(() => jest.advanceTimersByTime(1));
    expect(requests()).toBe(afterBackoff + 1);
  });

  it('checks at once when the connection comes back, or the tab comes back into view', () => {
    unreachable();
    renderGuard();

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(requests()).toBe(1);

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(requests()).toBe(2);
  });

  it('shows the page once a check succeeds, and redirects if one is refused', () => {
    unreachable();
    const { queryByText, queryByRole } = renderGuard();

    act(() => useAuthStore.setState({ isAuthenticated: true, isUnreachable: false }));
    expect(queryByText('protected')).not.toBeNull();
    expect(queryByRole('alert')).toBeNull();

    act(() => useAuthStore.getState().endSession('expired'));
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('&reason=expired'));
  });
});
