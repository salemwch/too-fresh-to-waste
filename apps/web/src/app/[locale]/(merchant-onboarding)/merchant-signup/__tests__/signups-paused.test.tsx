/**
 * Merchant sign-up while FEATURE_NEW_SIGNUPS is off.
 *
 * The API refuses the sign-up either way (403 SIGNUPS_PAUSED). The page reads
 * `GET /config/features` so a merchant is not asked for four steps of details
 * that cannot be used, keeps the form while the switch cannot be read, and
 * reads it again when the API refuses a sign-up it was still offering.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import MerchantSignupPage from '../page';

const mockGetFeatures = jest.fn();
const mockRegister = jest.fn();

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
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ register: mockRegister }) }));
jest.mock('@/services/auth.service', () => ({ authService: {} }));
jest.mock('@/services/public.service', () => ({
  publicService: { getFeatures: () => mockGetFeatures() },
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

const features = (newSignups: boolean) => ({
  data: {
    data: {
      onlinePayment: false,
      deliveryOrders: true,
      googleSignIn: true,
      googleSignup: newSignups,
      newSignups,
    },
  },
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale='en' messages={en}>
        <MerchantSignupPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGetFeatures.mockReset();
  mockRegister.mockReset();
});

it('says sign-ups are paused instead of the form, and still links to log in', async () => {
  mockGetFeatures.mockResolvedValue(features(false));
  renderPage();

  expect(await screen.findByText(m.signupsPausedTitle)).toBeInTheDocument();
  expect(screen.getByText(m.signupsPausedDescription)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'pick business' })).toBeNull();
  expect(screen.getByRole('link', { name: m.loginLink })).toHaveAttribute('href', '/login');
});

it('shows the form while sign-ups are open', async () => {
  mockGetFeatures.mockResolvedValue(features(true));
  renderPage();

  await waitFor(() => expect(mockGetFeatures).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'pick business' })).toBeInTheDocument();
  expect(screen.queryByText(m.signupsPausedTitle)).toBeNull();
});

it('keeps the form when the switches cannot be read (the API still enforces it)', async () => {
  mockGetFeatures.mockRejectedValue(new Error('Network Error'));
  renderPage();

  await waitFor(() => expect(mockGetFeatures).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'pick business' })).toBeInTheDocument();
});

it('reads the switch again after the API refuses with SIGNUPS_PAUSED, and pauses', async () => {
  mockGetFeatures.mockResolvedValueOnce(features(true));
  mockGetFeatures.mockResolvedValueOnce(features(false));
  mockRegister.mockRejectedValue({
    response: { status: 403, data: { code: 'SIGNUPS_PAUSED', message: 'Sign-ups are paused.' } },
  });
  renderPage();
  await waitFor(() => expect(mockGetFeatures).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole('button', { name: 'pick business' }));
  fireEvent.click(screen.getByRole('button', { name: m.next }));
  fireEvent.click(screen.getByRole('button', { name: m.next }));
  fireEvent.change(screen.getByLabelText(m.emailLabel), { target: { value: 'amira@lac.tn' } });
  fireEvent.click(screen.getByRole('button', { name: m.next }));
  fireEvent.change(await screen.findByLabelText(m.phoneLabel), { target: { value: '20123456' } });
  fireEvent.change(screen.getByLabelText(m.passwordLabel), {
    target: { value: 'Kq7@vW2!mZp9$Lx' },
  });
  fireEvent.click(screen.getByRole('button', { name: m.createAccount }));

  expect(await screen.findByText(m.signupsPausedTitle)).toBeInTheDocument();
  expect(mockRegister).toHaveBeenCalledTimes(1);
  expect(mockGetFeatures).toHaveBeenCalledTimes(2);
});
