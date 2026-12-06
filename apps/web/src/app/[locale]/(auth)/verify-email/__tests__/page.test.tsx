/**
 * A failed or expired verification link offers a new one: the page asks for
 * the address (the link carries only a token) and posts it to
 * `/auth/resend-verification`. The answer is the same whether or not an
 * account is waiting, so the confirmation is neutral; the route is throttled,
 * so a 429 gets its own message.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import VerifyEmailPage from '../page';

const mockResend = jest.fn();
const mockVerify = jest.fn();
jest.mock('@/services/auth.service', () => ({
  authService: {
    resendVerification: (...args: unknown[]) => mockResend(...args),
    verifyEmail: (...args: unknown[]) => mockVerify(...args),
  },
}));
let mockSearch = '';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
}));
const mockReplace = jest.fn();
const mockAppLink = jest.fn((path: string) => 'tftw://' + path);
jest.mock('@/lib/mobile-app-link', () => ({
  mobileAppLink: (path: string) => mockAppLink(path),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/verify-email',
}));

const rejectWith = (status: number) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
    data: { message: 'raw backend text' },
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

function renderAndResend(email = 'someone@example.tn') {
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <VerifyEmailPage />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByLabelText(en.auth.verifyResend.prompt), {
    target: { value: email },
  });
  fireEvent.click(screen.getByRole('button', { name: en.auth.verifyResend.button }));
}

beforeEach(() => {
  mockSearch = '';
  mockResend.mockReset();
  mockVerify.mockReset();
  mockReplace.mockReset();
  mockAppLink.mockClear();
});

describe('verify-email failure: resend', () => {
  it('shows the failure with a resend form and the way back to sign in', () => {
    render(
      <NextIntlClientProvider locale='en' messages={en}>
        <VerifyEmailPage />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('heading', { name: en.auth.verifyEmailFailedTitle })).toBeTruthy();
    expect(screen.getByLabelText(en.auth.verifyResend.prompt)).toHaveAttribute('type', 'email');
    expect(
      screen.getByRole('link', { name: en.auth.verifyEmailFailedBackToLogin }),
    ).toHaveAttribute('href', '/login');
  });

  it('sends the address and confirms neutrally, focusing the confirmation', async () => {
    mockResend.mockResolvedValue({ data: { data: undefined } });
    renderAndResend();

    const status = await screen.findByRole('status');
    expect(mockResend).toHaveBeenCalledWith('someone@example.tn');
    expect(status).toHaveTextContent(en.auth.verifyResend.sent);
    await waitFor(() => expect(status).toHaveFocus());
    expect(screen.queryByRole('button', { name: en.auth.verifyResend.button })).toBeNull();
  });

  it('429 -> the translated "too many requests" message, and the form stays', async () => {
    mockResend.mockRejectedValue(rejectWith(429));
    renderAndResend();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.auth.verifyResend.tooMany);
    expect(alert).not.toHaveTextContent('raw backend text');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.getByLabelText(en.auth.verifyResend.prompt)).toHaveValue('someone@example.tn');
  });

  it('any other failure -> the translated retry message', async () => {
    mockResend.mockRejectedValue(rejectWith(500));
    renderAndResend();

    expect(await screen.findByRole('alert')).toHaveTextContent(en.auth.verifyResend.failed);
  });
});

describe('verify-email outcomes', () => {
  const page = () => (
    <NextIntlClientProvider locale='en' messages={en}>
      <VerifyEmailPage />
    </NextIntlClientProvider>
  );
  const setUserAgent = (ua: string) =>
    Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: ua });
  const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8)';
  afterEach(() => setUserAgent(DESKTOP));

  const expectFailure = (message: string) => {
    expect(screen.getByRole('heading', { name: en.auth.verifyEmailFailedTitle })).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByLabelText(en.auth.verifyResend.prompt)).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  };

  it.each(['status=success', 'status=error', 'status=expired'])(
    'a leftover %s with no token is an incomplete link, never a success',
    search => {
      setUserAgent(ANDROID);
      mockSearch = search;
      render(page());
      expectFailure(en.auth.verifyEmailMissingToken);
      expect(mockVerify).not.toHaveBeenCalled();
      expect(mockAppLink).not.toHaveBeenCalled();
    },
  );

  it('no token and no status: says the link is incomplete, with resend', () => {
    mockSearch = '';
    render(page());
    expectFailure(en.auth.verifyEmailMissingToken);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('a token the server refuses: its reason and reference, with resend, after the spinner', async () => {
    mockSearch = 'token=used';
    mockVerify.mockRejectedValue(
      new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
        data: { message: 'This link was already used.', errorId: 'ERR-55' },
        status: 400,
        statusText: '',
        headers: {},
        config: {} as InternalAxiosRequestConfig,
      }),
    );
    render(page());
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();

    expect(
      await screen.findByRole('heading', { name: en.auth.verifyEmailFailedTitle }),
    ).toBeTruthy();
    expectFailure('This link was already used.');
    expect(screen.getByText(en.common.errorReference.replace('{id}', 'ERR-55'))).toBeTruthy();
    expect(mockVerify).toHaveBeenCalledWith({ token: 'used' });
    // A failure keeps the URL: the link may be retried from the email.
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('a token verified: success, and the spent token leaves the URL', async () => {
    mockSearch = 'token=fresh';
    mockVerify.mockResolvedValue({ data: { data: { user: { role: 'consumer' } } } });
    render(page());

    expect(
      await screen.findByRole('heading', { name: en.auth.verifyEmailSuccessTitle }),
    ).toBeTruthy();
    expect(screen.getByText(en.auth.verifyEmailConsumerMessage)).toBeTruthy();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/verify-email'));
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledTimes(1);
  });

  it('a merchant verified gets the dashboard path', async () => {
    mockSearch = 'token=fresh';
    mockVerify.mockResolvedValue({ data: { data: { user: { role: 'merchant' } } } });
    render(page());
    expect(await screen.findByText(en.auth.verifyEmailMerchantMessage)).toBeTruthy();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/verify-email'));
  });

  it('a consumer verified on a phone: the app is opened once, the token leaves the URL', async () => {
    setUserAgent(ANDROID);
    mockSearch = 'token=fresh';
    mockVerify.mockResolvedValue({ data: { data: { user: { role: 'consumer' } } } });
    const { rerender } = render(page());

    expect(
      await screen.findByRole('heading', { name: en.auth.verifyEmailSuccessTitle }),
    ).toBeTruthy();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/verify-email'));
    expect(mockAppLink).toHaveBeenCalledTimes(1);
    expect(mockAppLink).toHaveBeenCalledWith('verify-email?status=success');

    // The URL without its token: still the success, nothing sent or opened again.
    mockSearch = '';
    rerender(page());
    expect(screen.getByRole('heading', { name: en.auth.verifyEmailSuccessTitle })).toBeTruthy();
    expect(mockAppLink).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockVerify).toHaveBeenCalledTimes(1);
  });
});
