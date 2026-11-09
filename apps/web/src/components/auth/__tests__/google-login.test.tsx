/**
 * "Continue with Google" on the login page: sign-in only, landing where the
 * password sign-in lands, and a business owner with no account is sent to the
 * merchant sign-up rather than given a customer account.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { GoogleLogin } from '../google-login';

const mockGoogleSignIn = jest.fn();
const mockAnnounceSession = jest.fn();
let mockOpen = true;
let mockConfigured = true;
let mockCredentialCount = 0;
let mockButtonMounts = 0;

jest.mock('@/hooks/use-feature-flags', () => ({ useGoogleSignInOpen: () => mockOpen }));
jest.mock('@/services/auth.service', () => ({
  authService: { googleSignIn: (dto: unknown) => mockGoogleSignIn(dto) },
}));
jest.mock('@/lib/session-channel', () => ({
  announceSession: (signal: unknown) => mockAnnounceSession(signal),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
// Google's own button has its own test; here each click hands out a new credential.
jest.mock('@/components/auth/google-sign-in-config', () => ({
  ...jest.requireActual('@/components/auth/google-sign-in-config'),
  isGoogleSignInConfigured: () => mockConfigured,
}));
jest.mock('@/components/auth/google-sign-in-button', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    GoogleSignInButton: ({ onCredential }: { onCredential: (idToken: string) => void }) => {
      useEffect(() => {
        mockButtonMounts += 1;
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

const ORIGIN = 'http://localhost';
/** jsdom cannot navigate, so the hard navigation is recorded here. */
let navigatedTo: string | null = null;
const originalLocation = window.location;

function openAt(search = '') {
  navigatedTo = null;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: ORIGIN,
      search,
      get href() {
        return `${ORIGIN}/en/login`;
      },
      set href(destination: string) {
        navigatedTo = destination;
      },
    },
  });
}

const onBusyChange = jest.fn();
const onMfaChallenge = jest.fn();

function renderLogin({ locale = 'en', disabled = false } = {}) {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <GoogleLogin
        disabled={disabled}
        onBusyChange={onBusyChange}
        onMfaChallenge={onMfaChallenge}
      />
    </NextIntlClientProvider>,
  );
}

const signedIn = (role: string) => ({ data: { data: { success: true, user: { role } } } });
const refusal = (status: number, code: string, message: string) => ({
  response: { status, data: { code, message } },
});
const clickGoogle = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

beforeEach(() => {
  mockGoogleSignIn.mockReset();
  mockAnnounceSession.mockReset();
  onBusyChange.mockReset();
  onMfaChallenge.mockReset();
  mockOpen = true;
  mockConfigured = true;
  mockCredentialCount = 0;
  mockButtonMounts = 0;
  openAt();
});

afterAll(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

it.each([
  ['Google sign-in is switched off', () => (mockOpen = false)],
  ['no client id is configured', () => (mockConfigured = false)],
])('shows nothing when %s', (_label, setUp) => {
  setUp();
  const { container } = renderLogin();
  expect(container).toBeEmptyDOMElement();
});

it('signs in only (never creates an account) and tells the other tabs', async () => {
  mockGoogleSignIn.mockResolvedValue(signedIn('merchant'));
  renderLogin();
  clickGoogle();

  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
  expect(mockGoogleSignIn).toHaveBeenCalledWith({ idToken: 'id-token-1', signInOnly: true });
  expect(mockAnnounceSession).toHaveBeenCalledWith({ type: 'started' });
  expect(onBusyChange).toHaveBeenCalledWith(true);
  // Still busy until the page unloads, so nothing can be sent twice.
  expect(onBusyChange).not.toHaveBeenCalledWith(false);
});

it.each([
  ['merchant', '/en/merchant/dashboard'],
  ['location_manager', '/en/merchant/dashboard'],
  ['admin', '/en/admin/dashboard'],
  ['moderator', '/en/admin/dashboard'],
  ['consumer', '/en'],
  ['driver', '/en'],
])('a %s lands where the password sign-in sends them', async (role, destination) => {
  mockGoogleSignIn.mockResolvedValue(signedIn(role));
  renderLogin();
  clickGoogle();
  await waitFor(() => expect(navigatedTo).toBe(destination));
});

it('goes back to the page that sent them', async () => {
  mockGoogleSignIn.mockResolvedValue(signedIn('merchant'));
  openAt('?callbackUrl=%2Fen%2Fmerchant%2Forders');
  renderLogin();
  clickGoogle();
  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/orders'));
});

it('ignores a callback to another site', async () => {
  mockGoogleSignIn.mockResolvedValue(signedIn('merchant'));
  openAt('?callbackUrl=https%3A%2F%2Fevil.example%2F');
  renderLogin();
  clickGoogle();
  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
});

it('no account for that Google address: says so and links to the merchant sign-up', async () => {
  mockGoogleSignIn.mockRejectedValue(
    refusal(404, 'GOOGLE_ACCOUNT_NOT_FOUND', 'There is no account for this Google address yet.'),
  );
  renderLogin();
  clickGoogle();

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('There is no account for this Google address yet.');
  expect(alert.querySelector('a[href="/merchant-signup"]')).toHaveTextContent(
    en.auth.signUpBusiness,
  );
  await waitFor(() => expect(alert).toHaveFocus());
  expect(navigatedTo).toBeNull();
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
});

it('after a refusal a new button (a new nonce) is drawn, and the next try sends the new credential', async () => {
  mockGoogleSignIn
    .mockRejectedValueOnce(refusal(401, 'GOOGLE_TOKEN_INVALID', 'Could not be verified.'))
    .mockResolvedValueOnce(signedIn('merchant'));
  renderLogin();
  const mountsBefore = mockButtonMounts;
  clickGoogle();

  expect(await screen.findByRole('alert')).toHaveTextContent('Could not be verified.');
  expect(screen.getByRole('alert').querySelector('a')).toBeNull();
  expect(mockButtonMounts).toBe(mountsBefore + 1);

  clickGoogle();
  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
  expect(mockGoogleSignIn).toHaveBeenLastCalledWith({ idToken: 'id-token-2', signInOnly: true });
});

it('with no network, says so in the page language', async () => {
  mockGoogleSignIn.mockRejectedValue(new Error('Network Error'));
  renderLogin({ locale: 'ar' });
  clickGoogle();
  expect(await screen.findByRole('alert')).toHaveTextContent(ar.auth.networkError);
});

it('cannot be used while the password form is being sent', () => {
  renderLogin({ disabled: true });
  const wrapper = screen.getByRole('button', { name: 'Continue with Google' }).parentElement!;
  expect(wrapper).toHaveAttribute('aria-disabled', 'true');
  expect(wrapper.className).toMatch(/pointer-events-none/);
});

describe('an account with two-step verification on', () => {
  const challenge = (mfaToken: unknown) => ({
    data: { data: { success: true, requiresMFA: true, mfaToken, user: { role: 'merchant' } } },
  });

  it('hands the challenge to the page, which asks for the code: no session, no navigation', async () => {
    mockGoogleSignIn.mockResolvedValue(challenge('challenge-1'));
    renderLogin();
    clickGoogle();

    await waitFor(() => expect(onMfaChallenge).toHaveBeenCalledWith('challenge-1'));
    expect(navigatedTo).toBeNull();
    // No cookies were set, so the other tabs have nothing to check yet.
    expect(mockAnnounceSession).not.toHaveBeenCalled();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a string', 42],
  ])(
    'a challenge with a %s token is not a sign-in: it fails with a message',
    async (_label, mfaToken) => {
      mockGoogleSignIn.mockResolvedValue(challenge(mfaToken));
      renderLogin();
      clickGoogle();

      expect(await screen.findByRole('alert')).toHaveTextContent(en.auth.networkError);
      expect(onMfaChallenge).not.toHaveBeenCalled();
      expect(navigatedTo).toBeNull();
      expect(mockAnnounceSession).not.toHaveBeenCalled();
    },
  );
});
