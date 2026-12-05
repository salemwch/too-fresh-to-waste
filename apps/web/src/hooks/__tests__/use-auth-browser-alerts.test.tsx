/**
 * Signing out releases this browser's alerts while the session still exists:
 * `DELETE /notifications/device-token` needs the cookies `POST /auth/logout`
 * clears, so the release must finish (or time out) before that request goes.
 * The release itself is `lib/browser-alerts` (its own suite) and the time box
 * `lib/browser-alerts-sign-out` (real here, its own suite too); here, the
 * order, that a release failure cannot stop the sign-out, and that a release
 * that never ends cannot hold it past the time box.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useAuthStore } from '@/lib/auth';
import { RELEASE_TIMEOUT_MS } from '@/lib/browser-alerts-sign-out';
import { authService } from '@/services/auth.service';

import { useAuth } from '../use-auth';

const calls: string[] = [];
const mockRelease = jest.fn();

jest.mock('next-intl', () => ({ useLocale: () => 'ar' }));
jest.mock('@/services/auth.service', () => ({
  authService: { login: jest.fn(), logout: jest.fn() },
}));
jest.mock('@/lib/browser-alerts', () => ({
  releaseBrowserAlerts: () => mockRelease(),
}));

const replace = jest.fn();

beforeEach(() => {
  calls.length = 0;
  jest.clearAllMocks();
  useAuthStore.setState({
    user: { userId: 'u1' } as never,
    isAuthenticated: true,
    isLoading: false,
    isLoggingOut: false,
    sessionEndReason: null,
    isUnreachable: false,
  });
  (authService.logout as jest.Mock).mockImplementation(async () => {
    calls.push('logout');
  });
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, replace },
  });
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

it('releases the alerts before the session ends', async () => {
  let finishRelease!: () => void;
  mockRelease.mockImplementation(
    () =>
      new Promise<void>(resolve => {
        calls.push('release started');
        finishRelease = () => {
          calls.push('release done');
          resolve();
        };
      }),
  );
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    result.current.logout();
  });
  expect(calls).toEqual(['release started']);
  expect(authService.logout).not.toHaveBeenCalled();

  await act(async () => finishRelease());

  expect(calls).toEqual(['release started', 'release done', 'logout']);
  expect(replace).toHaveBeenCalledWith('/ar/login');
});

it('still signs out when the release module cannot load or throws', async () => {
  mockRelease.mockRejectedValue(new Error('chunk load failed'));
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    result.current.logout();
  });

  expect(authService.logout).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledWith('/ar/login');
});

it('signs out once the time box is up when the release never ends', async () => {
  jest.useFakeTimers();
  try {
    mockRelease.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      result.current.logout();
      await jest.advanceTimersByTimeAsync(RELEASE_TIMEOUT_MS - 1);
    });
    expect(authService.logout).not.toHaveBeenCalled();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });
    expect(authService.logout).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/ar/login');
  } finally {
    jest.useRealTimers();
  }
});

it('signs out the same when there was nothing to release', async () => {
  mockRelease.mockResolvedValue(undefined);
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    result.current.logout();
  });

  expect(mockRelease).toHaveBeenCalledTimes(1);
  expect(authService.logout).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledWith('/ar/login');
});
