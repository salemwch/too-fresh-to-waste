/**
 * The forgot-password form. `POST /auth/forgot-password` answers the same for
 * every address, so a success is the neutral "check your email", and a
 * failure is never about the email typed: the message is announced and
 * focused, and the address stays. The route is throttled; a 429 says so,
 * with the same words as the verify-email resend.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../messages/en.json';
import { ForgotPasswordForm } from '../forgot-password-form';

const mockForgot = jest.fn();
jest.mock('@/services/auth.service', () => ({
  authService: { forgotPassword: (...args: unknown[]) => mockForgot(...args) },
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({
    href,
    children,
    replace: _replace,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    replace?: boolean;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/forgot-password',
}));

const rejectWith = (status: number) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
    data: { message: 'raw backend text' },
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

beforeEach(() => mockForgot.mockReset());

function submit(email = 'someone@example.tn') {
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <ForgotPasswordForm />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByLabelText(new RegExp(en.auth.email)), {
    target: { value: email },
  });
  fireEvent.click(screen.getByRole('button', { name: en.auth.sendResetLink }));
}

it('sends the address and shows the neutral "check your email"', async () => {
  mockForgot.mockResolvedValue({ data: { data: undefined } });
  submit();

  expect(await screen.findByRole('heading', { name: en.auth.checkEmail })).toBeTruthy();
  expect(mockForgot).toHaveBeenCalledWith({ email: 'someone@example.tn' });
  expect(screen.queryByRole('button', { name: en.auth.sendResetLink })).toBeNull();
});

it('a failure keeps the form and the address, announcing and focusing the message', async () => {
  mockForgot.mockRejectedValue(rejectWith(500));
  submit();

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(en.auth.forgotPasswordError);
  expect(alert).not.toHaveTextContent('raw backend text');
  await waitFor(() => expect(alert).toHaveFocus());
  expect(screen.getByLabelText(new RegExp(en.auth.email))).toHaveValue('someone@example.tn');
  expect(screen.getByRole('button', { name: en.auth.sendResetLink })).toBeEnabled();
});

it('429 -> the translated "too many requests" message the resend uses, focused', async () => {
  mockForgot.mockRejectedValue(rejectWith(429));
  submit();

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(en.auth.verifyResend.tooMany);
  await waitFor(() => expect(alert).toHaveFocus());
});

it('a network failure (no response) is the generic message', async () => {
  mockForgot.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));
  submit();

  expect(await screen.findByRole('alert')).toHaveTextContent(en.auth.forgotPasswordError);
});
