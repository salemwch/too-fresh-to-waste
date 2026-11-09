/**
 * The kill switches as the pages read them: open until the server says
 * otherwise, and Google sign-up needs Google sign-in on as well.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

import { useGoogleSignInOpen, useGoogleSignupOpen, useSignupsOpen } from '../use-feature-flags';

import type { ReactNode } from 'react';

const mockGetFeatures = jest.fn();

jest.mock('@/services/public.service', () => ({
  publicService: { getFeatures: () => mockGetFeatures() },
}));

function renderSwitches() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => ({
      signups: useSignupsOpen(),
      googleSignIn: useGoogleSignInOpen(),
      googleSignup: useGoogleSignupOpen(),
    }),
    { wrapper },
  );
}

const features = (overrides: Record<string, boolean>) => ({
  data: { data: { newSignups: true, googleSignIn: true, googleSignup: true, ...overrides } },
});

beforeEach(() => mockGetFeatures.mockReset());

it('everything is open while the switches load', () => {
  mockGetFeatures.mockReturnValue(new Promise(() => {}));
  const { result } = renderSwitches();
  expect(result.current).toEqual({ signups: true, googleSignIn: true, googleSignup: true });
});

it('everything stays open when the switches cannot be read (the API refuses by itself)', async () => {
  mockGetFeatures.mockRejectedValue(new Error('Network Error'));
  const { result } = renderSwitches();
  // One retry, then the read has failed for good.
  await waitFor(() => expect(mockGetFeatures).toHaveBeenCalledTimes(2));
  expect(result.current).toEqual({ signups: true, googleSignIn: true, googleSignup: true });
});

it.each([
  ['all on', {}, { signups: true, googleSignIn: true, googleSignup: true }],
  [
    'sign-ups off',
    { newSignups: false },
    { signups: false, googleSignIn: true, googleSignup: true },
  ],
  [
    'Google sign-in off: Google sign-up goes with it',
    { googleSignIn: false },
    { signups: true, googleSignIn: false, googleSignup: false },
  ],
  [
    'Google sign-up off: signing in with Google still works',
    { googleSignup: false },
    { signups: true, googleSignIn: true, googleSignup: false },
  ],
])('%s', async (_label, overrides, expected) => {
  mockGetFeatures.mockResolvedValue(features(overrides));
  const { result } = renderSwitches();
  await waitFor(() => expect(result.current).toEqual(expected));
  // One read shared by the three hooks.
  expect(mockGetFeatures).toHaveBeenCalledTimes(1);
});

it('a switch missing from an older API counts as open', async () => {
  mockGetFeatures.mockResolvedValue({ data: { data: { newSignups: true } } });
  const { result } = renderSwitches();
  await waitFor(() => expect(mockGetFeatures).toHaveBeenCalled());
  await waitFor(() =>
    expect(result.current).toEqual({ signups: true, googleSignIn: true, googleSignup: true }),
  );
});
