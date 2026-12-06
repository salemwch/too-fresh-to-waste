/**
 * The merchant signup password field uses the shared `PasswordVisibilityToggle`:
 * a named toggle (`aria-pressed`, translated), in the Tab order, at the
 * logical end of the field. Its own button had no name, no pressed state and
 * a physical `right-3.5` that sat on the wrong side in Arabic.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import MerchantSignupPage from '../page';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  // The locale-aware router hands its navigations to the browser's (mocked above).
  useRouter: () =>
    (jest.requireMock('next/navigation') as { useRouter: () => unknown }).useRouter(),
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ register: jest.fn() }) }));
jest.mock('@/services/auth.service', () => ({ authService: {} }));
jest.mock('@/hooks/use-feature-flags', () => ({
  FEATURE_FLAGS_QUERY_KEY: ['config', 'features'],
  useSignupsOpen: () => true,
  useGoogleSignupOpen: () => false,
}));
jest.mock('@/services/geolocation.service', () => ({
  geolocationService: {
    getPlacePhone: () => Promise.resolve({ data: { data: { phoneNumber: null } } }),
  },
}));
jest.mock('@/components/merchant-signup/business-search-autocomplete', () => ({
  BusinessSearchAutocomplete: ({ onSelect }: { onSelect: (details: unknown) => void }) => (
    <button
      type='button'
      onClick={() =>
        onSelect({
          name: 'Boulangerie Lac',
          googlePlaceId: 'place-1',
          coords: { lat: 36.8, lng: 10.2 },
          formattedAddress: 'Lac 2, Tunis',
          types: ['bakery'],
        })
      }
    >
      pick business
    </button>
  ),
}));

const m = en.merchantSignup;

function reachPasswordStep() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale='en' messages={en}>
        <MerchantSignupPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'pick business' }));
  fireEvent.click(screen.getByRole('button', { name: m.next }));
  fireEvent.click(screen.getByRole('button', { name: m.next }));
  fireEvent.change(screen.getByLabelText(m.emailLabel), { target: { value: 'amira@lac.tn' } });
  fireEvent.click(screen.getByRole('button', { name: m.next }));
  return screen.getByLabelText(m.passwordLabel);
}

it('the password toggle is named, pressed when shown, reachable, and on the logical end', () => {
  const password = reachPasswordStep();
  const toggle = screen.getByRole('button', { name: en.common.showPassword });

  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(toggle).toHaveAttribute('aria-controls', password.id);
  expect(toggle).not.toHaveAttribute('tabindex');
  expect(toggle.className).toMatch(/\bend-0\b/);
  expect(toggle.className).not.toMatch(/\bright-/);
  expect(password).toHaveAttribute('type', 'password');

  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(password).toHaveAttribute('type', 'text');
});
