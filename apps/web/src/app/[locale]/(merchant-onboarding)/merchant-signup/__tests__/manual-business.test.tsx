/**
 * A business Google Maps does not list: the merchant types it in on the find
 * step (name, street, city, a map pin), then goes on exactly as with a Google
 * business, on both paths. The payload carries `locationSource: 'manual'` and
 * never a place id or Google types; a pin outside Tunisia is refused before
 * anything is sent, and the API's refusals land on the field they are about.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { SUPPORT_EMAIL } from '@foodwaste/shared';

import ar from '../../../../../messages/ar.json';
import en from '../../../../../messages/en.json';
import MerchantSignupPage from '../page';

const mockGoogleMerchantSignup = jest.fn();
const mockRegister = jest.fn();
const mockGetPlacePhone = jest.fn();
let mockGoogleOpen = true;
let mockMapsKey = '';
let mockMapFails = false;
let mockCredentialCount = 0;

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
jest.mock('@/lib/session-channel', () => ({ announceSession: jest.fn() }));
jest.mock('@/lib/google-maps', () => ({
  get GOOGLE_MAPS_API_KEY() {
    return mockMapsKey;
  },
  TUNIS_CENTRE: { lat: 36.8065, lng: 10.1815 },
}));
jest.mock('@/components/auth/google-sign-in-config', () => ({
  ...jest.requireActual('@/components/auth/google-sign-in-config'),
  isGoogleSignInConfigured: () => true,
}));
jest.mock('@/components/auth/lazy-google-sign-in-button', () => ({
  LazyGoogleSignInButton: ({ onCredential }: { onCredential: (idToken: string) => void }) => (
    <button
      type='button'
      onClick={() => {
        mockCredentialCount += 1;
        onCredential(`id-token-${mockCredentialCount}`);
      }}
    >
      Continue with Google
    </button>
  ),
}));
// Google Maps itself is not loaded in jsdom: the map hands out the points a
// click or a drag would, or reports that it could not load.
jest.mock('@/components/merchant-signup/lazy-business-pin-map', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    LazyBusinessPinMap: ({
      onPin,
      onUnavailable,
      label,
    }: {
      onPin: (point: { lat: number; lng: number }) => void;
      onUnavailable: () => void;
      label: string;
    }) => {
      useEffect(() => {
        if (mockMapFails) onUnavailable();
      }, [onUnavailable]);
      return (
        <div role='application' aria-label={label}>
          <button type='button' onClick={() => onPin({ lat: 36.85, lng: 10.19 })}>
            click map in Tunis
          </button>
          <button type='button' onClick={() => onPin({ lat: 41.9, lng: 12.5 })}>
            drag pin to Rome
          </button>
        </div>
      );
    },
  };
});
jest.mock('@/components/merchant-signup/business-search-autocomplete', () => ({
  BusinessSearchAutocomplete: ({
    onSelect,
    onNotListed,
  }: {
    onSelect: (details: unknown) => void;
    onNotListed?: () => void;
  }) => (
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
      <button type='button' onClick={onNotListed}>
        no results, add by hand
      </button>
    </>
  ),
}));

const m = en.merchantSignup;
const SIGNED_IN = { data: { data: { success: true, user: { role: 'merchant' } } } };
const refusal = (status: number, body: Record<string, unknown>) => ({
  response: { status, data: body },
});

const MANUAL_BUSINESS = {
  locationSource: 'manual',
  name: 'Boulangerie Ennasr',
  latitude: 36.85,
  longitude: 10.19,
  formattedAddress: '12 Rue de Marseille',
  addressComponents: { city: 'Tunis' },
  establishmentType: 'bakery',
};

const originalLocation = window.location;
const originalGeolocation = navigator.geolocation;
const getCurrentPosition = jest.fn();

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
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const nextButton = () => screen.getByRole('button', { name: m.next });

/** The find step, by hand: name, street, city (with surrounding spaces), the pin from a map click. */
function fillManualBusiness() {
  click(m.notOnGoogleMaps);
  type(m.manualNameLabel, '  Boulangerie Ennasr ');
  type(m.manualStreetLabel, '12 Rue de Marseille');
  type(m.manualCityLabel, ' Tunis ');
  click('click map in Tunis');
}

/** Past the find step (the schema check is loaded on demand) and the type step. */
async function continueToTypeAndChoose() {
  await act(async () => {
    fireEvent.click(nextButton());
  });
  await screen.findByText(m.storeTypeLabel);
  fireEvent.click(screen.getByLabelText(m.storeTypeLabel));
  click(m.typeBakery);
}

beforeEach(() => {
  mockGoogleMerchantSignup.mockReset();
  mockRegister.mockReset();
  mockGetPlacePhone.mockReset().mockResolvedValue({ data: { data: { phoneNumber: null } } });
  mockGoogleOpen = true;
  mockMapsKey = 'test-maps-key';
  mockMapFails = false;
  mockCredentialCount = 0;
  getCurrentPosition.mockReset();
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition },
  });
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, href: 'http://localhost/en/merchant-signup' },
  });
});

afterAll(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: originalGeolocation,
  });
});

describe('the find step', () => {
  it('offers "not on Google Maps" and "Or email us" under the search', () => {
    mockGoogleOpen = false;
    renderPage();
    expect(screen.getByRole('button', { name: m.notOnGoogleMaps })).toBeInTheDocument();
    const mail = screen.getByRole('link', { name: m.emailUs });
    expect(mail.getAttribute('href')).toBe(
      `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(m.emailUsSubject)}`,
    );
  });

  it('switches inline to the form, keeps "Or email us", and goes back to the search', () => {
    mockGoogleOpen = false;
    renderPage();
    click(m.notOnGoogleMaps);
    expect(screen.getByText(m.manualDescription)).toBeInTheDocument();
    expect(screen.getByLabelText(m.manualNameLabel)).toBeInTheDocument();
    expect(screen.getByRole('application', { name: m.manualMapLabel })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: m.emailUs })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'pick business' })).toBeNull();
    // Nothing placed yet: Continue waits.
    expect(nextButton()).toBeDisabled();

    click(m.manualBackToSearch);
    expect(screen.getByRole('button', { name: 'pick business' })).toBeInTheDocument();
    expect(screen.getByText(m.step1Description)).toBeInTheDocument();
  });

  it('is reached from an empty search too', () => {
    mockGoogleOpen = false;
    renderPage();
    click('no results, add by hand');
    expect(screen.getByLabelText(m.manualStreetLabel)).toBeInTheDocument();
  });

  it('refuses a pin outside Tunisia before sending, and takes a corrected one', () => {
    mockGoogleOpen = false;
    renderPage();
    fillManualBusiness();
    click('drag pin to Rome');
    expect(screen.getByText(m.manualPinOutsideTunisia)).toBeInTheDocument();
    expect(nextButton()).toBeDisabled();

    click('click map in Tunis');
    expect(screen.queryByText(m.manualPinOutsideTunisia)).toBeNull();
    expect(screen.getByText('36.85000, 10.19000')).toBeInTheDocument();
    expect(nextButton()).toBeEnabled();
  });

  it('checks the typed business against the shared schema: a one-letter city stays on the step', async () => {
    mockGoogleOpen = false;
    renderPage();
    fillManualBusiness();
    type(m.manualCityLabel, 'T');
    type(m.manualNameLabel, 'B');
    await act(async () => {
      fireEvent.click(nextButton());
    });
    expect(screen.getByText(m.manualCityError)).toBeInTheDocument();
    expect(screen.getByText(m.manualNameError)).toBeInTheDocument();
    expect(screen.getByLabelText(m.manualCityLabel)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(m.storeTypeLabel)).toBeNull();
    // Typing in a field clears its own error only.
    type(m.manualCityLabel, 'Tunis');
    expect(screen.queryByText(m.manualCityError)).toBeNull();
    expect(screen.getByText(m.manualNameError)).toBeInTheDocument();
  });
});

describe('the pin without a map', () => {
  it.each([
    ['no key is configured', () => (mockMapsKey = '')],
    ['the map fails to load', () => (mockMapFails = true)],
  ])('when %s, says so and places the pin from the current location', (_label, setUp) => {
    setUp();
    mockGoogleOpen = false;
    getCurrentPosition.mockImplementation((ok: PositionCallback) =>
      ok({ coords: { latitude: 36.81, longitude: 10.18 } } as GeolocationPosition),
    );
    renderPage();
    click(m.notOnGoogleMaps);
    expect(screen.getByText(m.manualMapUnavailable)).toBeInTheDocument();
    expect(screen.queryByRole('application')).toBeNull();

    click(m.manualUseLocation);
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(screen.getByText('36.81000, 10.18000')).toBeInTheDocument();
  });

  it('refuses a current location outside Tunisia', () => {
    mockGoogleOpen = false;
    getCurrentPosition.mockImplementation((ok: PositionCallback) =>
      ok({ coords: { latitude: 48.85, longitude: 2.35 } } as GeolocationPosition),
    );
    renderPage();
    fillManualBusiness();
    click(m.manualUseLocation);
    expect(screen.getByText(m.manualPinOutsideTunisia)).toBeInTheDocument();
    expect(nextButton()).toBeDisabled();
  });

  it.each([
    [1, m.manualLocationDenied],
    [2, m.manualLocationUnavailable],
    [3, m.manualLocationTimeout],
  ])('a location error %i has its own sentence and leaves the pin unset', (code, sentence) => {
    mockGoogleOpen = false;
    getCurrentPosition.mockImplementation((_ok: PositionCallback, fail: PositionErrorCallback) =>
      fail({ code } as GeolocationPositionError),
    );
    renderPage();
    click(m.notOnGoogleMaps);
    click(m.manualUseLocation);
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(screen.queryByText(m.manualPinPlaced)).toBeNull();
  });

  it('a browser without geolocation says the location is unavailable', () => {
    mockGoogleOpen = false;
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
    renderPage();
    click(m.notOnGoogleMaps);
    click(m.manualUseLocation);
    expect(screen.getByRole('alert')).toHaveTextContent(m.manualLocationUnavailable);
  });
});

describe('email path with a business typed by hand', () => {
  async function reachCredentials() {
    mockGoogleOpen = false;
    renderPage();
    fillManualBusiness();
    await continueToTypeAndChoose();
    click(m.next);
    type(m.emailLabel, 'amira@ennasr.tn');
    click(m.next);
    await act(async () => {});
    type(m.passwordLabel, 'Kq7@vW2!mZp9$Lx');
    // No listing to read a phone from: it is asked for, and required.
    expect(screen.getByRole('button', { name: m.createAccount })).toBeDisabled();
    type(m.phoneLabel, '20123456');
  }

  it('sends the manual business exactly: no googlePlaceId, no types', async () => {
    mockRegister.mockResolvedValue({ success: true });
    await reachCredentials();
    click(m.createAccount);

    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    expect(mockRegister).toHaveBeenCalledWith({
      email: 'amira@ennasr.tn',
      password: 'Kq7@vW2!mZp9$Lx',
      phoneNumber: '+21620123456',
      role: 'merchant',
      businessInfo: MANUAL_BUSINESS,
    });
    expect(mockGetPlacePhone).not.toHaveBeenCalled();
  });

  it("sends the shared link's referral code, read from the URL when the form is sent", async () => {
    mockRegister.mockResolvedValue({ success: true });
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        href: 'http://localhost/en/merchant-signup',
        search: '?ref=FRIEND7',
      },
    });
    await reachCredentials();
    click(m.createAccount);

    await waitFor(() => expect(mockRegister).toHaveBeenCalledTimes(1));
    expect(mockRegister.mock.calls[0][0]).toMatchObject({ referralCode: 'FRIEND7' });
  });

  it('LOCATION_OUTSIDE_TUNISIA from the API goes back to the pin with the page’s own copy', async () => {
    mockRegister.mockRejectedValue(
      refusal(400, { code: 'LOCATION_OUTSIDE_TUNISIA', message: 'Server text.' }),
    );
    await reachCredentials();
    click(m.createAccount);

    expect(await screen.findByText(m.manualPinOutsideTunisia)).toBeInTheDocument();
    expect(screen.queryByText('Server text.')).toBeNull();
    // Everything typed is kept.
    expect(screen.getByLabelText(m.manualStreetLabel)).toHaveValue('12 Rue de Marseille');
  });

  it('a field refusal from the API is shown on that field, in the API’s words', async () => {
    mockRegister.mockRejectedValue(
      refusal(400, {
        code: 'VALIDATION_FAILED',
        message: 'Some details are not valid.',
        errors: [
          { field: 'businessInfo.addressComponents.city', message: 'La ville est trop courte.' },
        ],
      }),
    );
    await reachCredentials();
    click(m.createAccount);

    expect(await screen.findByText('La ville est trop courte.')).toBeInTheDocument();
    expect(screen.getByLabelText(m.manualCityLabel)).toHaveAttribute('aria-invalid', 'true');
  });

  it('a type refusal goes back to the type step', async () => {
    mockRegister.mockRejectedValue(
      refusal(400, {
        code: 'VALIDATION_FAILED',
        errors: [{ field: 'businessInfo.establishmentType', message: 'Choisissez un type.' }],
      }),
    );
    await reachCredentials();
    click(m.createAccount);

    expect(await screen.findByText('Choisissez un type.')).toBeInTheDocument();
    expect(screen.getByText(m.storeTypeLabel)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(m.storeTypeLabel));
    click(m.typeCafe);
    expect(screen.queryByText('Choisissez un type.')).toBeNull();
  });
});

describe('Google path with a business typed by hand', () => {
  async function reachGoogleFinish() {
    renderPage();
    click('Continue with Google');
    fillManualBusiness();
    await continueToTypeAndChoose();
    type(m.phoneLabel, '98765432');
  }

  it('sends the manual business exactly and signs in', async () => {
    mockGoogleMerchantSignup.mockResolvedValue(SIGNED_IN);
    await reachGoogleFinish();
    click(m.createAccount);

    await waitFor(() => expect(window.location.href).toBe('/en/merchant/dashboard'));
    expect(mockGoogleMerchantSignup).toHaveBeenCalledWith({
      idToken: 'id-token-1',
      phoneNumber: '+21698765432',
      businessInfo: MANUAL_BUSINESS,
    });
    const sent = mockGoogleMerchantSignup.mock.calls[0][0].businessInfo;
    expect(sent).not.toHaveProperty('googlePlaceId');
    expect(sent).not.toHaveProperty('types');
  });

  it('after LOCATION_OUTSIDE_TUNISIA, the corrected pin goes with the same credential', async () => {
    mockGoogleMerchantSignup
      .mockRejectedValueOnce(refusal(400, { code: 'LOCATION_OUTSIDE_TUNISIA' }))
      .mockResolvedValueOnce(SIGNED_IN);
    await reachGoogleFinish();
    click(m.createAccount);

    expect(await screen.findByText(m.manualPinOutsideTunisia)).toBeInTheDocument();
    click('click map in Tunis');
    await act(async () => {
      fireEvent.click(nextButton());
    });
    click(m.createAccount);

    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(2));
    expect(mockGoogleMerchantSignup.mock.calls[1][0].idToken).toBe('id-token-1');
  });

  it('a Google pick dropped for the hand form takes its listing phone and guessed type with it', async () => {
    mockGetPlacePhone.mockResolvedValue({ data: { data: { phoneNumber: '+21671123456' } } });
    renderPage();
    click('Continue with Google');
    click('pick business');
    click('no results, add by hand');
    type(m.manualNameLabel, 'Boulangerie Ennasr');
    type(m.manualStreetLabel, '12 Rue de Marseille');
    type(m.manualCityLabel, 'Tunis');
    click('click map in Tunis');
    await act(async () => {
      fireEvent.click(nextButton());
    });

    expect(await screen.findByLabelText(m.phoneLabel)).toHaveValue('');
    expect(screen.queryByText('+216 71 123 456')).toBeNull();
    expect(screen.getByText(m.selectTypePlaceholder)).toBeInTheDocument();
  });

  it('a Google business is sent as google_places, with its place id', async () => {
    mockGoogleMerchantSignup.mockResolvedValue(SIGNED_IN);
    mockGetPlacePhone.mockResolvedValue({ data: { data: { phoneNumber: '+21671123456' } } });
    renderPage();
    click('Continue with Google');
    // Typed by hand first, then back to the search: the pick is what is sent.
    click(m.notOnGoogleMaps);
    type(m.manualNameLabel, 'Not this one');
    click(m.manualBackToSearch);
    click('pick business');
    click(m.next);
    await screen.findByText('+216 71 123 456');
    click(m.createAccount);

    await waitFor(() => expect(mockGoogleMerchantSignup).toHaveBeenCalledTimes(1));
    expect(mockGoogleMerchantSignup.mock.calls[0][0].businessInfo).toEqual({
      locationSource: 'google_places',
      name: 'Boulangerie Lac',
      googlePlaceId: 'place-1',
      latitude: 36.8,
      longitude: 10.2,
      formattedAddress: 'Lac 2, Tunis',
      types: ['bakery'],
      establishmentType: 'bakery',
    });
  });
});

describe('Arabic', () => {
  it('shows the form in Arabic', () => {
    mockGoogleOpen = false;
    renderPage('ar');
    click(ar.merchantSignup.notOnGoogleMaps);
    const form = screen.getByText(ar.merchantSignup.manualDescription).closest('div')!;
    expect(form).toBeInTheDocument();
    expect(screen.getByLabelText(ar.merchantSignup.manualCityLabel)).toBeInTheDocument();
    expect(
      within(document.body).getByRole('button', { name: ar.merchantSignup.manualUseLocation }),
    ).toBeInTheDocument();
  });
});
