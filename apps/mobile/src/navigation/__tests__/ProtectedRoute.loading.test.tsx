/**
 * ProtectedRoute while auth is busy. `isLoading` is set by every auth thunk,
 * profile saves and sign-out included, so it must never replace a signed-in
 * screen, and nothing here shows a spinner.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';
import { ActivityIndicator, Text as RNText } from 'react-native';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
  };
});

jest.mock('@/design-system/providers', () => ({
  useTheme: () => ({ colors: { background: '#fff', primary: '#1E4448' } }),
}));

jest.mock('@/features/auth/store/authSlice', () => ({
  logoutAsync: jest.fn(() => ({ type: 'auth/logout' })),
}));

jest.mock('@/services/authRefresh', () => ({
  refreshTokenSafe: jest.fn(async () => ({ success: true })),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

let mockAuthState: Record<string, unknown> = {};
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: mockAuthState }),
  useAppDispatch: () => jest.fn(() => ({ finally: (cb: () => void) => cb() })),
}));

import en from '@/i18n/locales/en.json';

import { ProtectedRoute } from '../ProtectedRoute';

const CHILD = 'protected-content';

const state = (over: Record<string, unknown>) => ({
  isAuthenticated: true,
  isLoading: false,
  sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  user: { userId: 'u1', role: 'consumer', isEmailVerified: true },
  isUserSynced: true,
  ...over,
});

const renderRoute = () =>
  render(
    <ProtectedRoute>
      <RNText>{CHILD}</RNText>
    </ProtectedRoute>,
  );

describe('ProtectedRoute while auth is busy', () => {
  it('keeps a signed-in screen on screen (a profile save or sign-out starting)', () => {
    mockAuthState = state({ isLoading: true });
    renderRoute();
    expect(screen.getByText(CHILD)).toBeTruthy();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('signed out and still resolving: neither the screen, a spinner nor "access denied"', () => {
    mockAuthState = state({ isAuthenticated: false, isLoading: true, user: null });
    renderRoute();
    expect(screen.queryByText(CHILD)).toBeNull();
    expect(screen.queryByText(en.auth.accessDeniedTitle)).toBeNull();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('signed out and settled: the unauthorized view, not the screen', () => {
    mockAuthState = state({ isAuthenticated: false, isLoading: false, user: null });
    renderRoute();
    expect(screen.queryByText(CHILD)).toBeNull();
    expect(screen.getByText(en.auth.accessDeniedTitle)).toBeTruthy();
  });

  it('busy but with the wrong role still shows no screen', () => {
    mockAuthState = state({
      isLoading: true,
      user: { userId: 'u1', role: 'driver', isEmailVerified: true },
    });
    render(
      <ProtectedRoute requiredRoles={['consumer' as never]}>
        <RNText>{CHILD}</RNText>
      </ProtectedRoute>,
    );
    expect(screen.queryByText(CHILD)).toBeNull();
  });
});
