/**
 * Merchant sign-up with Google: Google -> business -> type, with the phone
 * shown from the Google listing (asked for only when it has none) -> signed
 * in. The email path stays, offered beside Google and as the way out when
 * Google cannot finish.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../../messages/ar.json';
import en from '../../../../../messages/en.json';
import MerchantSignupPage from '../page';

const mockGoogleMerchantSignup = jest.fn();
const mockRegister = jest.fn();
const mockGetPlacePhone = jest.fn();
const mockAnnounceSession = jest.fn();
const mockRouterBack = jest.fn();
let mockGoogleOpen = true;
let mockGoogleConfigured = true;
let mockCredentialCount = 0;
let mockGoogleButtonMounts = 0;

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockRouterBack }),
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
jest.mock('@/hooks/use-feature-flags', () => ({
  FEATURE_FLAGS_QUERY_KEY: ['config', 'features'],
  useSignupsOpen: () => true,
  useGoogleSignupOpen: () => mockGoogleOpen,
}));
jest.mock('@/services/auth.service', () => ({
  authService: {
    googleMerchantSignup: (dto: unknown) => mockGoogleMerchantSignup(dto),
    resendVerification: jest.fn(),
  },
}));
jest.mock('@/services/geolocation.service', () => ({
  geolocationService: { getPlacePhone: (placeId: string) => mockGetPlacePhone(placeId) },
}));
jest.mock('@/lib/session-channel', () => ({
  announceSession: (signal: unknown) => mockAnnounceSession(signal),
}));
// Google's own button is covered by its own test; here it hands out a new credential per click.
jest.mock('@/components/auth/google-sign-in-config', () => ({
  ...jest.requireActual('@/components/auth/google-sign-in-config'),
  isGoogleSignInConfigured: () => mockGoogleConfigured,
}));
jest.mock('@/components/auth/lazy-google-sign-in-button', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    LazyGoogleSignInButton: ({ onCredential }: { onCredential: (idToken: string) => void }) => {
      useEffect(() => {
        mockGoogleButtonMounts += 1;
      }, []);
      return (
        <button
          type='button'
          onClick={() => {
            mockCredentialCount += 1;
            onCredential(`id-token-${mockCredentialCount}`);
          }}
        >
          Continue with Google
        </button>
      );
    },
  };
});
jest.mock('@/components/merchant-signup/business-search-autocomplete', () => ({
  BusinessSearchAutocomplete: ({ onSelect }: { onSelect: (details: unknown) => void }) => (
    <>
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
      <button
        type='button'
        onClick={() =>
          onSelect({
            name: 'Café Marsa',
            googlePlaceId: 'place-2',
            coords: { lat: 36.9, lng: 10.3 },
            formattedAddress: 'La Marsa',
            types: ['cafe'],
          })
        }
      >
        pick other business
      </button>
    </>
  ),
}));

const m = en.merchantSignup;
const LISTING_PHONE = '+21671123456';
const SIGNED_IN = { data: { data: { success: true, user: { role: 'merchant' } } } };

const listing = (phoneNumber: string | null) => ({ data: { data: { phoneNumber } } });
const refusal = (status: number, code: string, message: string) => ({
  response: { status, data: { code, message } },
});

const originalLocation = window.location;

function renderPage(locale: 'en' | 'ar' = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
        <MerchantSignupPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** The form's Back button (the chevron above the steps does the same). */
const back = () => fireEvent.click(screen.getAllByRole('button', { name: m.back }).at(-1)!);

/** Google, then the business, then on to the last step (type + phone). */
async function reachGoogleFinish() {
  renderPage();
  click('Continue with Google');
  click('pick business');
  click(m.next);
  // The listing's phone is read when the business is picked.
  await waitFor(() => expect(mockGetPlacePhone).toHaveBeenCalledWith('place-1'));
  await screen.findByText(m.storeTypeLabel);
}

const createButton = () => screen.getByRole('button', { name: m.createAccount });

beforeEach(() => {
  mockGoogleMerchantSignup.mockReset();
  mockRegister.mockReset();
  mockGetPlacePhone.mockReset().mockResolvedValue(listing(LISTING_PHONE));
  mockAnnounceSession.mockReset();
  mockRouterBack.mockReset();
  mockGoogleOpen = true;
  mockGoogleConfigured = true;
  mockCredentialCount = 0;
  mockGoogleButtonMounts = 0;
  // jsdom does not navigate; the page's hard navigation is read from here.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, href: 'http://localhost/en/merchant-signup' },
  });
});

afterAll(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

describe('the choice', () => {
  it('offers Google and the email path first', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: m.identityTitle })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.useEmailInstead })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'pick business' })).toBeNull();
  });

  it.each([
    ['the Google switches are off', () => (mockGoogleOpen = false)],
    ['no Google client id is configured', () => (mockGoogleConfigured = false)],
  ])('opens on the email path when %s', (_label, setUp) => {
    setUp();
    renderPage();
    expect(screen.queryByRole('heading', { name: m.identityTitle })).toBeNull();
    expect(screen.getByRole('button', { name: 'pick business' })).toBeInTheDocument();
  });

  it('is written in Arabic on an Arabic page', () => {
    renderPage('ar');
    expect(
      screen.getByRole('heading', { name: ar.merchantSignup.identityTitle }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: ar.merchantSignup.useEmailInstead }),
    ).toBeInTheDocument();
  });

  it('has the back chevron too, which returns to the page before', () => {
    renderPage();
    const chevrons = screen.getAllByRole('button', { name: m.back });
    expect(chevrons).toHaveLength(1);
    fireEvent.click(chevrons[0]!);
    expect(mockRouterBack).toHaveBeenCalledTimes(1);
  });

  it('goes back to the choice from the first Google step', () => {
    renderPage();
    click('Continue with Google');
    back();
    expect(screen.getByRole('heading', { name: m.identityTitle })).toBeInTheDocument();
  });
});

describe('Google path', () => {
  it('shows the listing phone, sends it with the business, signs in and opens the dashboard', async () => {
    mockGoogleMerchantSignup.mockResolvedValue(SIGNED_IN);
    await reachGoogleFinish();

    expect(await screen.findByText('+216 71 123 456')).toBeInTheDocument();
    expect(screen.getByText(m.phoneFromListing)).toBeInTheDocument();
    expect(screen.queryByLabelText(m.phoneLabel)).toBeNull();

    click(m.createAccount);

    await waitFor(() => expect(window.location.href).toBe('/en/merchant/dashboard'));
    expect(mockGoogleMerchantSignup).toHaveBeenCalledWith({
      idToken: 'id-token-1',
      phoneNumber: LISTING_PHONE,
      businessInfo: {
        locationSource: 'google_places',
        name: 'Boulangerie Lac',
        googlePlaceId: 'place-1',
        latitude: 36.8,
        longitude: 10.2,
        formattedAddress: 'Lac 2, Tunis',
        types: ['bakery'],
        establishmentType: 'bakery',
      },
    });
    expect(mockAnnounceSession).toHaveBeenCalledWith({ type: 'started' });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("sends the shared link's referral code, read from the URL when the form is sent", async () => {
    mockGoogleMerchantSignup.mockResolvedValue(SIGNED_IN);
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        href: 'http://localhost/en/merchant-signup',
        search: '?ref=FRIEND7',
      },
    });
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);

    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(1));
    expect(mockGoogleMerchantSignup.mock.calls[0][0]).toMatchObject({ referralCode: 'FRIEND7' });
  });

  it('asks for the phone only when the listing has none, and waits for eight digits', async () => {
    mockGetPlacePhone.mockResolvedValue(listing(null));
    mockGoogleMerchantSignup.mockResolvedValue(SIGNED_IN);
    await reachGoogleFinish();

    const phone = await screen.findByLabelText(m.phoneLabel);
    expect(createButton()).toBeDisabled();
    fireEvent.change(phone, { target: { value: '2012345' } });
    expect(createButton()).toBeDisabled();
    fireEvent.change(phone, { target: { value: '20 123 456' } });
    expect(createButton()).toBeEnabled();

    click(m.createAccount);
    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(1));
    expect(mockGoogleMerchantSignup.mock.calls[0][0]).toMatchObject({
      phoneNumber: '+21620123456',
    });
  });

  it.each([
    ['cannot be read', () => mockGetPlacePhone.mockRejectedValue(new Error('Network Error'))],
    ['is outside Tunisia', () => mockGetPlacePhone.mockResolvedValue(listing('+33612345678'))],
  ])('asks for the phone when the listing number %s', async (_label, setUp) => {
    setUp();
    await reachGoogleFinish();
    expect(await screen.findByLabelText(m.phoneLabel)).toHaveValue('');
  });

  it('"Change number" opens the field on the listing number and sends the new one', async () => {
    mockGoogleMerchantSignup.mockResolvedValue(SIGNED_IN);
    await reachGoogleFinish();

    fireEvent.click(await screen.findByRole('button', { name: m.changePhone }));
    const phone = screen.getByLabelText(m.phoneLabel);
    expect(phone).toHaveValue('71123456');
    expect(phone).toHaveFocus();
    fireEvent.change(phone, { target: { value: '98765432' } });

    click(m.createAccount);
    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(1));
    expect(mockGoogleMerchantSignup.mock.calls[0][0]).toMatchObject({
      phoneNumber: '+21698765432',
    });
  });

  it('a second click while it is sending sends nothing more', async () => {
    mockGoogleMerchantSignup.mockReturnValue(new Promise(() => {}));
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);
    fireEvent.click(screen.getByRole('button', { name: m.submitting }));
    expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(1);
  });

  it('a refused phone is shown on the field, and the corrected form goes with the same credential', async () => {
    mockGoogleMerchantSignup
      .mockRejectedValueOnce(refusal(400, 'INVALID_PHONE', 'Enter a valid phone number.'))
      .mockResolvedValueOnce(SIGNED_IN);
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);

    const phone = await screen.findByLabelText(m.phoneLabel);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid phone number.');
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(phone, { target: { value: '20123456' } });
    click(m.createAccount);

    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(2));
    expect(mockGoogleMerchantSignup.mock.calls[1][0]).toMatchObject({
      idToken: 'id-token-1',
      phoneNumber: '+21620123456',
    });
    expect(mockCredentialCount).toBe(1);
  });

  it('a business already registered goes back to the search with the reason, until another is picked', async () => {
    mockGoogleMerchantSignup.mockRejectedValue(
      refusal(409, 'LOCATION_ALREADY_REGISTERED', 'This business location is already registered.'),
    );
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This business location is already registered.',
    );
    expect(screen.getByRole('button', { name: 'pick business' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.next })).toBeDisabled();
    click('pick other business');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: m.next })).toBeEnabled();
  });

  it('an expired credential asks for Google again in place of the button, and resends the same form with the new one', async () => {
    mockGoogleMerchantSignup
      .mockRejectedValueOnce(refusal(401, 'GOOGLE_TOKEN_INVALID', 'Could not be verified.'))
      .mockResolvedValueOnce(SIGNED_IN);
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');
    const mountsBefore = mockGoogleButtonMounts;

    click(m.createAccount);

    expect(await screen.findByText(m.googleExpired)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.createAccount })).toBeNull();
    expect(mockGoogleButtonMounts).toBe(mountsBefore + 1);

    click('Continue with Google');

    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(2));
    expect(mockGoogleMerchantSignup.mock.calls[1][0]).toMatchObject({
      idToken: 'id-token-2',
      phoneNumber: LISTING_PHONE,
      businessInfo: { googlePlaceId: 'place-1' },
    });
    await waitFor(() => expect(window.location.href).toBe('/en/merchant/dashboard'));
  });

  it.each(['GOOGLE_ACCOUNT_EXISTS', 'EMAIL_ALREADY_REGISTERED'])(
    '%s says so with a way to log in, and asks Google again (the credential is spent)',
    async code => {
      mockGoogleMerchantSignup.mockRejectedValue(
        refusal(409, code, 'You already have an account.'),
      );
      await reachGoogleFinish();
      await screen.findByText('+216 71 123 456');

      click(m.createAccount);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('You already have an account.');
      expect(alert.querySelector('a[href="/login"]')).not.toBeNull();
      expect(screen.queryByRole('button', { name: m.createAccount })).toBeNull();
      expect(window.location.href).toBe('http://localhost/en/merchant-signup');

      // Another Google account: the same form goes with a new credential.
      mockGoogleMerchantSignup.mockResolvedValueOnce(SIGNED_IN);
      click('Continue with Google');
      await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(2));
      expect(mockGoogleMerchantSignup.mock.calls[1][0]).toMatchObject({ idToken: 'id-token-2' });
      await waitFor(() => expect(window.location.href).toBe('/en/merchant/dashboard'));
    },
  );

  it('when Google sign-up is switched off, it offers the email path with the business, type and phone kept', async () => {
    mockGoogleMerchantSignup.mockRejectedValue(
      refusal(403, 'GOOGLE_SIGNUP_UNAVAILABLE', 'Please sign up with your email.'),
    );
    mockRegister.mockResolvedValue({ success: true });
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);
    expect(await screen.findByRole('alert')).toHaveTextContent('Please sign up with your email.');
    click(m.useEmailInstead);

    fireEvent.change(screen.getByLabelText(m.emailLabel), { target: { value: 'amira@lac.tn' } });
    click(m.next);
    expect(await screen.findByText('+216 71 123 456')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(m.passwordLabel), {
      target: { value: 'Kq7@vW2!mZp9$Lx' },
    });
    click(m.createAccount);

    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    expect(mockRegister.mock.calls[0][0]).toMatchObject({
      email: 'amira@lac.tn',
      phoneNumber: LISTING_PHONE,
      role: 'merchant',
      businessInfo: { googlePlaceId: 'place-1', establishmentType: 'bakery' },
    });
  });

  it.each([
    ['GOOGLE_SIGNUP_UNAVAILABLE', true],
    ['GOOGLE_SIGN_IN_UNAVAILABLE', true],
    ['GOOGLE_EMAIL_UNVERIFIED', false],
    ['GOOGLE_EMAIL_MISSING', false],
  ])(
    '%s offers the email path; the switches are read again only when one changed (%s)',
    async (code, rereads) => {
      const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
      try {
        mockGoogleMerchantSignup.mockRejectedValue(
          refusal(403, code, 'Please sign up with your email.'),
        );
        await reachGoogleFinish();
        await screen.findByText('+216 71 123 456');
        invalidate.mockClear();

        click(m.createAccount);

        expect(await screen.findByRole('button', { name: m.useEmailInstead })).toBeInTheDocument();
        const featureReads = invalidate.mock.calls.filter(
          ([filters]) =>
            JSON.stringify(filters?.queryKey) === JSON.stringify(['config', 'features']),
        );
        expect(featureReads).toHaveLength(rereads ? 1 : 0);
      } finally {
        invalidate.mockRestore();
      }
    },
  );

  it('a server failure shows the page’s own sentence, never the raw text', async () => {
    mockGoogleMerchantSignup.mockRejectedValue(
      refusal(500, 'INTERNAL_ERROR', 'TypeError: cannot read x'),
    );
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);

    expect(await screen.findByRole('alert')).toHaveTextContent(m.errorGeneric);
    expect(screen.queryByText(/TypeError/)).toBeNull();
    // Whether the nonce was spent is unknown, so the retry takes a new credential.
    expect(screen.queryByRole('button', { name: m.createAccount })).toBeNull();
    mockGoogleMerchantSignup.mockResolvedValueOnce(SIGNED_IN);
    click('Continue with Google');
    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(2));
    expect(mockGoogleMerchantSignup.mock.calls[1][0]).toMatchObject({ idToken: 'id-token-2' });
  });

  it('a two-step challenge is not a session: no navigation, a generic message, Google again', async () => {
    mockGoogleMerchantSignup.mockResolvedValue({
      data: {
        data: { success: true, requiresMFA: true, mfaToken: 'c', user: { role: 'merchant' } },
      },
    });
    await reachGoogleFinish();
    await screen.findByText('+216 71 123 456');

    click(m.createAccount);

    expect(await screen.findByRole('alert')).toHaveTextContent(m.errorGeneric);
    expect(window.location.href).toBe('http://localhost/en/merchant-signup');
    expect(mockAnnounceSession).not.toHaveBeenCalled();
  });
});

describe('email path', () => {
  async function reachCredentials() {
    renderPage();
    click(m.useEmailInstead);
    click('pick business');
    click(m.next);
    click(m.next);
    fireEvent.change(screen.getByLabelText(m.emailLabel), { target: { value: 'amira@lac.tn' } });
    click(m.next);
    await act(async () => {});
  }

  it('needs the phone now: without a listing number it waits for one, then sends it', async () => {
    mockGetPlacePhone.mockResolvedValue(listing(null));
    mockRegister.mockResolvedValue({ success: true });
    await reachCredentials();

    fireEvent.change(screen.getByLabelText(m.passwordLabel), {
      target: { value: 'Kq7@vW2!mZp9$Lx' },
    });
    expect(createButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(m.phoneLabel), { target: { value: '20123456' } });
    click(m.createAccount);

    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    expect(mockRegister.mock.calls[0][0]).toMatchObject({ phoneNumber: '+21620123456' });
    expect(await screen.findByText(m.checkInboxTitle)).toBeInTheDocument();
    expect(mockGoogleMerchantSignup).not.toHaveBeenCalled();
  });

  it('prefills the listing number, and another listing never replaces a number the merchant typed', async () => {
    mockGetPlacePhone.mockImplementation((placeId: string) =>
      Promise.resolve(listing(placeId === 'place-1' ? LISTING_PHONE : '+21672000000')),
    );
    await reachCredentials();
    expect(await screen.findByText('+216 71 123 456')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: m.changePhone }));
    fireEvent.change(screen.getByLabelText(m.phoneLabel), { target: { value: '55123456' } });
    back();
    back();
    back();
    click('pick other business');
    click(m.next);
    click(m.next);
    click(m.next);

    await waitFor(() => expect(mockGetPlacePhone).toHaveBeenCalledWith('place-2'));
    expect(screen.getByLabelText(m.phoneLabel)).toHaveValue('55123456');
    expect(screen.queryByText('+216 72 000 000')).toBeNull();
  });

  it('an untouched listing number follows the business', async () => {
    mockGetPlacePhone.mockImplementation((placeId: string) =>
      Promise.resolve(listing(placeId === 'place-1' ? LISTING_PHONE : '+21672000000')),
    );
    await reachCredentials();
    expect(await screen.findByText('+216 71 123 456')).toBeInTheDocument();

    back();
    back();
    back();
    click('pick other business');
    click(m.next);
    click(m.next);
    click(m.next);

    expect(await screen.findByText('+216 72 000 000')).toBeInTheDocument();
  });
});
