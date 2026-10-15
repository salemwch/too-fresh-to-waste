/**
 * AuthProvider's session check on page load (GET /auth/me), for a session the
 * backend rejects.
 *
 * It must end the session (endSession), never mark a user sign-out (logout):
 * a sign-out sets isLoggingOut, which tells AuthGuard to stand aside, and the
 * protected page would keep rendering for nobody. A 403 straight from
 * /auth/me never passes through the refresh, so this is the only place it
 * becomes "suspended". And the ended session's cached data must go.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { useAuthStore } from '@/lib/auth';
import { authService } from '@/services/auth.service';

import { AuthProvider } from '../auth-provider';

jest.mock('next/navigation', () => ({ usePathname: () => '/fr/merchant/dashboard' }));
jest.mock('@/lib/api-client', () => ({ performRefreshOnce: jest.fn() }));
jest.mock('@/services/auth.service', () => ({ authService: { getProfile: jest.fn() } }));

const getProfile = authService.getProfile as jest.MockedFunction<typeof authService.getProfile>;

const refused = (status: number) =>
  new AxiosError('Refused', 'ERR_BAD_REQUEST', undefined, null, {
    data: { status, message: 'Refused.' },
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

const renderProvider = () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(['orders'], [{ id: 'previous-user-order' }]);
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <p>page</p>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return queryClient;
};

beforeEach(() => {
  getProfile.mockReset();
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: true,
    isLoggingOut: false,
    sessionEndReason: null,
  });
});

it.each([
  [401, 'expired'],
  [403, 'suspended'],
] as const)(
  'a %i on the check ends the session as %s, without a sign-out',
  async (status, reason) => {
    getProfile.mockRejectedValue(refused(status));
    renderProvider();

    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe(reason));
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.isLoading).toBe(false);
    // Not a user sign-out, so AuthGuard still sends this page to sign in.
    expect(state.isLoggingOut).toBe(false);
  },
);

it('drops the ended session’s cached data', async () => {
  getProfile.mockRejectedValue(refused(401));
  const queryClient = renderProvider();

  await waitFor(() => expect(queryClient.getQueryData(['orders'])).toBeUndefined());
});

it('keeps the session state as it was when the backend is only unreachable', async () => {
  getProfile.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  const queryClient = renderProvider();

  await waitFor(() => expect(useAuthStore.getState().isLoading).toBe(false));
  expect(useAuthStore.getState().sessionEndReason).toBeNull();
  expect(queryClient.getQueryData(['orders'])).toBeDefined();
});
