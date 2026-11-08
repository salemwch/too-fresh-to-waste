/**
 * Google's button: a fresh nonce from the API on every mount, written into
 * the ID token by Google; pop-up mode (FedCM stays blocked site-wide); the
 * credential reaches the caller and nothing else; a failure says so in the
 * page language and leaves the email path usable.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { GoogleSignInButton } from '../google-sign-in-button';

const getGoogleNonce = jest.fn();
jest.mock('@/services/auth.service', () => ({
  authService: { getGoogleNonce: () => getGoogleNonce() },
}));

// next/script: hand the test the callbacks instead of loading Google's script.
let scriptProps: { src: string; onReady?: () => void; onError?: () => void } | null = null;
jest.mock('next/script', () => ({
  __esModule: true,
  default: (props: { src: string; onReady?: () => void; onError?: () => void }) => {
    scriptProps = props;
    return null;
  },
}));

const initialize = jest.fn();
const renderButton = jest.fn();

async function renderButtonWith(
  onCredential = jest.fn(),
  { locale = 'en', clientId = 'web-client.apps.googleusercontent.com' } = {},
) {
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = clientId;
  const messages = locale === 'ar' ? ar : en;
  const view = render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <GoogleSignInButton onCredential={onCredential} />
    </NextIntlClientProvider>,
  );
  return { view, onCredential };
}

beforeEach(() => {
  scriptProps = null;
  getGoogleNonce.mockReset();
  initialize.mockReset();
  renderButton.mockReset();
  // Only Identity Services: the Maps half of the `google` global is not used here.
  window.google = {
    accounts: { id: { initialize, renderButton, cancel: jest.fn() } },
  } as unknown as typeof window.google;
});

afterEach(() => {
  delete window.google;
});

it('renders nothing when no Google client id is configured', async () => {
  const { view } = await renderButtonWith(jest.fn(), { clientId: '' });
  expect(view.container).toBeEmptyDOMElement();
  expect(scriptProps).toBeNull();
});

it('initialises Google with the nonce the API issued, in pop-up mode without FedCM', async () => {
  getGoogleNonce.mockResolvedValue({ data: { data: { nonce: 'n-123' } } });
  await renderButtonWith();

  await act(async () => scriptProps?.onReady?.());

  expect(initialize).toHaveBeenCalledTimes(1);
  expect(initialize.mock.calls[0][0]).toMatchObject({
    client_id: 'web-client.apps.googleusercontent.com',
    nonce: 'n-123',
    ux_mode: 'popup',
    use_fedcm_for_button: false,
    auto_select: false,
  });
  expect(renderButton).toHaveBeenCalledTimes(1);
});

it('hands the credential to the caller', async () => {
  getGoogleNonce.mockResolvedValue({ data: { data: { nonce: 'n-1' } } });
  const { onCredential } = await renderButtonWith();
  await act(async () => scriptProps?.onReady?.());

  const { callback } = initialize.mock.calls[0][0] as {
    callback: (r: { credential: string }) => void;
  };
  callback({ credential: 'id-token-jwt' });

  expect(onCredential).toHaveBeenCalledWith('id-token-jwt');
});

it('asks for one nonce per mount, however often Google reports ready', async () => {
  // A second nonce would replace the cookie the first credential depends on.
  getGoogleNonce.mockResolvedValue({ data: { data: { nonce: 'n-1' } } });
  await renderButtonWith();

  await act(async () => scriptProps?.onReady?.());
  await act(async () => scriptProps?.onReady?.());

  expect(getGoogleNonce).toHaveBeenCalledTimes(1);
});

it('loads Google in the page language', async () => {
  await renderButtonWith(jest.fn(), { locale: 'ar' });
  expect(scriptProps?.src).toBe('https://accounts.google.com/gsi/client?hl=ar');
});

it('says so in the page language when the nonce cannot be fetched, and draws no button', async () => {
  getGoogleNonce.mockRejectedValue(new Error('network'));
  await renderButtonWith(jest.fn(), { locale: 'ar' });

  await act(async () => scriptProps?.onReady?.());

  expect(await screen.findByRole('alert')).toHaveTextContent(ar.common.google.unavailable);
  expect(initialize).not.toHaveBeenCalled();
  expect(renderButton).not.toHaveBeenCalled();
});

it('says so when Google’s script cannot load (blocked or offline)', async () => {
  await renderButtonWith();
  act(() => scriptProps?.onError?.());
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(en.common.google.unavailable),
  );
  expect(getGoogleNonce).not.toHaveBeenCalled();
});
