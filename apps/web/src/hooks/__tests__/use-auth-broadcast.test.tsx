/**
 * Signing in and out tells this browser's other tabs (lib/session-channel).
 *
 * They share the cookies: a sign-out here leaves them signed out too, and they
 * must drop protected data now, not at their next request; a sign-in here
 * gives them a session to check. Driven through Node's real BroadcastChannel,
 * with "another tab" as a second instance on the same channel.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { BroadcastChannel as NodeBroadcastChannel } from 'node:worker_threads';

import { useAuthStore } from '@/lib/auth';
import { resetSessionChannelForTests } from '@/lib/session-channel';
import { unsavedChanges } from '@/lib/unsaved-changes';
import { authService } from '@/services/auth.service';

import { useAuth } from '../use-auth';

import type { ReactNode } from 'react';

jest.mock('next-intl', () => ({ useLocale: () => 'fr' }));
jest.mock('@/services/auth.service', () => ({
  authService: { login: jest.fn(), logout: jest.fn() },
}));

const flush = () => new Promise(resolve => setTimeout(resolve, 30));

let otherTab: NodeBroadcastChannel;
let heard: unknown[];
const replace = jest.fn();

beforeEach(() => {
  useAuthStore.setState({
    user: { userId: 'u1' } as never,
    isAuthenticated: true,
    isLoading: false,
    isLoggingOut: false,
    sessionEndReason: null,
    isUnreachable: false,
  });
  resetSessionChannelForTests();
  Object.assign(globalThis, { BroadcastChannel: NodeBroadcastChannel });
  otherTab = new NodeBroadcastChannel('tftw:session');
  heard = [];
  otherTab.onmessage = (event: unknown) => heard.push((event as MessageEvent).data);
  // The sign-out's hard navigation, which jsdom cannot perform.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, replace },
  });
});

afterEach(() => {
  otherTab.close();
  resetSessionChannelForTests();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

it('signing out tells the other tabs they are signed out too', async () => {
  (authService.logout as jest.Mock).mockResolvedValue({});
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    result.current.logout();
  });
  await flush();

  expect(heard).toEqual([{ type: 'ended', reason: 'signed-out' }]);
  expect(replace).toHaveBeenCalledWith('/fr/login');
});

it('still tells them when the sign-out request itself fails', async () => {
  (authService.logout as jest.Mock).mockRejectedValue(new Error('offline'));
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    result.current.logout();
  });
  await flush();

  expect(heard).toEqual([{ type: 'ended', reason: 'signed-out' }]);
});

it('signing in tells the other tabs to check their session again', async () => {
  (authService.login as jest.Mock).mockResolvedValue({
    data: { data: { success: true, user: { userId: 'u1' }, tokens: {} } },
  });
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    await result.current.login({ email: 'm@example.tn', password: 'x', rememberMe: false });
  });
  await flush();

  expect(heard).toEqual([{ type: 'started' }]);
});

it('a sign-in that did not finish (no user yet, e.g. MFA) tells nobody', async () => {
  (authService.login as jest.Mock).mockResolvedValue({
    data: { data: { success: false, requiresMfa: true } },
  });
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    await result.current.login({ email: 'm@example.tn', password: 'x', rememberMe: false });
  });
  await flush();

  expect(heard).toEqual([]);
});

it('a two-step challenge (the API sends the user, but no session) marks nothing signed in and tells nobody', async () => {
  useAuthStore.setState({ user: null, isAuthenticated: false });
  const challenge = {
    success: true,
    requiresMFA: true,
    mfaToken: 'challenge-1',
    user: { userId: 'u1', role: 'admin' },
  };
  (authService.login as jest.Mock).mockResolvedValue({ data: { data: challenge } });
  const { result } = renderHook(() => useAuth(), { wrapper });

  let returned: unknown;
  await act(async () => {
    returned = await result.current.login({
      email: 'a@example.tn',
      password: 'x',
      rememberMe: false,
    });
  });
  await flush();

  // The page reads the challenge from the answer and asks for the code.
  expect(returned).toEqual(challenge);
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  expect(useAuthStore.getState().user).toBeNull();
  expect(useAuthStore.getState().isLoading).toBe(false);
  expect(heard).toEqual([]);
});

it('a request refused during the sign-out is that sign-out, not an expired session', async () => {
  // POST /auth/logout clears the cookies; a request already out (the
  // back-in-view check, a poll) then has its refresh refused, and the API
  // client ends the session the way it would for an expired one.
  (authService.logout as jest.Mock).mockImplementation(async () => {
    useAuthStore.getState().endSession('expired');
    return {};
  });
  const { result } = renderHook(() => useAuth(), { wrapper });

  await act(async () => {
    result.current.logout();
  });
  await flush();

  // The other tabs hear one thing, and the true one.
  expect(heard).toEqual([{ type: 'ended', reason: 'signed-out' }]);
  // Nothing here reads it as expired either: the sign-out navigates itself.
  expect(useAuthStore.getState().sessionEndReason).toBeNull();
  expect(useAuthStore.getState().isLoggingOut).toBe(true);
});

describe('signing out with unsaved changes (DESIGN.md §15.6)', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    unsavedChanges.cancel();
    unsavedChanges.release('form');
  });

  it('asks first: "Keep editing" keeps the session, "Discard and leave" ends it', async () => {
    (authService.logout as jest.Mock).mockResolvedValue({});
    unsavedChanges.hold('form');
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      result.current.logout();
    });
    await flush();
    expect(unsavedChanges.getSnapshot().pending).toBe(true);
    expect(authService.logout).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);

    unsavedChanges.cancel();
    await flush();
    expect(authService.logout).not.toHaveBeenCalled();

    await act(async () => {
      result.current.logout();
    });
    await act(async () => {
      unsavedChanges.confirm();
    });
    await flush();
    expect(authService.logout).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/fr/login');
  });
});
