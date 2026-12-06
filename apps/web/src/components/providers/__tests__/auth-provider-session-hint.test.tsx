/**
 * The AuthProvider's check on page load, against the session hint the
 * middleware keeps (lib/session-hint.ts).
 *
 * A browser with no session cookie used to ask GET /auth/me on every page view
 * and be refused; on a public page it now settles signed out without asking.
 * Everything that must still ask is pinned here too: a hinted browser, a
 * protected page, and any check that is requested rather than run on mount.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { act, render, waitFor } from '@testing-library/react';

import { useAuthStore } from '@/lib/auth';
import { authService } from '@/services/auth.service';

import { AuthProvider } from '../auth-provider';

let mockPathname = '/fr';
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));
jest.mock('@/lib/api-client', () => ({ performRefreshOnce: jest.fn() }));
jest.mock('@/services/auth.service', () => ({ authService: { getProfile: jest.fn() } }));

const getProfile = authService.getProfile as jest.MockedFunction<typeof authService.getProfile>;

const USER = { userId: 'u1', email: 'merchant@example.test', role: 'merchant' };

function setHint(present: boolean): void {
  document.cookie = present
    ? 'fw_has_session=1; path=/'
    : 'fw_has_session=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
}

function renderProvider(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale='fr' messages={{}}>
        <AuthProvider>
          <p>page</p>
        </AuthProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getProfile.mockReset();
  getProfile.mockResolvedValue({ data: { data: USER } } as Awaited<
    ReturnType<typeof authService.getProfile>
  >);
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: true,
    isLoggingOut: false,
    sessionEndReason: null,
    isUnreachable: false,
    sessionCheckRequest: 0,
  });
  mockPathname = '/fr';
  setHint(false);
});

afterAll(() => setHint(false));

describe('a public page', () => {
  it('with no session hint, settles signed out without asking the server', () => {
    renderProvider();

    expect(getProfile).not.toHaveBeenCalled();
    const state = useAuthStore.getState();
    expect(state.isLoading).toBe(false);
    expect(state.isAuthenticated).toBe(false);
    // Not an ended session: nothing is announced to other tabs, and AuthGuard
    // has no "expired" to report for someone who never signed in.
    expect(state.sessionEndReason).toBeNull();
  });

  it('with the hint, asks the server and signs the user in', async () => {
    setHint(true);
    renderProvider();

    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().user).toEqual(USER);
  });

  it('still asks when a check is requested (another tab signed in), hint or not', async () => {
    renderProvider();
    expect(getProfile).not.toHaveBeenCalled();

    act(() => useAuthStore.getState().requestSessionCheck());

    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
  });
});

describe('a protected page', () => {
  it.each(['/fr/merchant/dashboard', '/ar/admin/users'])(
    '%s asks the server even with no hint',
    async pathname => {
      mockPathname = pathname;
      renderProvider();

      await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
    },
  );
});
