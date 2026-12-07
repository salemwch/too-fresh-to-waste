/**
 * The reset-password form against the backend's error codes, and its
 * keyboard / screen-reader behaviour.
 *
 * Two things were wrong and nothing covered the form:
 * - it read `message.type === 'PASSWORD_REUSE_VIOLATION'`, a shape the backend
 *   never sent, so a reused password always got the generic error;
 * - it sent passwords the server's 12-character policy rejects.
 * And with no token in the URL it showed a form that could only fail.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../messages/en.json';
import { ResetPasswordForm } from '../reset-password-form';

const mockResetPassword = jest.fn();
jest.mock('@/services/auth.service', () => ({
  authService: { resetPassword: (...args: unknown[]) => mockResetPassword(...args) },
}));
const mockRouterReplace = jest.fn();
// The page's URL is the test's: the token check reads it while rendering, the
// submit when the form is sent.
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
const setSearch = (search: string) =>
  window.history.replaceState(null, '', `/en/reset-password${search ? `?${search}` : ''}`);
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
  useRouter: () => ({ replace: mockRouterReplace }),
  usePathname: () => '/reset-password',
}));

const STRONG = 'Correct@Horse9Battery';

const rejectWith = (status: number, data: unknown) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, null, {
    data,
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

const field = (id: string) => document.getElementById(id) as HTMLInputElement;

function renderForm() {
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <ResetPasswordForm />
    </NextIntlClientProvider>,
  );
}

function submit(password: string, confirm: string = password) {
  renderForm();
  fireEvent.change(field('password'), { target: { value: password } });
  fireEvent.change(field('confirmPassword'), { target: { value: confirm } });
  fireEvent.submit(field('password').form as HTMLFormElement);
}

beforeEach(() => {
  mockResetPassword.mockReset();
  mockRouterReplace.mockReset();
  setSearch('token=abc');
});

describe('ResetPasswordForm', () => {
  it('does not send a password the policy rejects, and says what the rule is', async () => {
    submit('abcdefghijkl');

    expect(
      await screen.findByText(en.auth.passwordRequirements.replace('{min}', '12')),
    ).toBeTruthy();
    expect(mockResetPassword).not.toHaveBeenCalled();
  });

  it('PASSWORD_REUSED -> the reuse message', async () => {
    mockResetPassword.mockRejectedValue(
      rejectWith(400, { code: 'PASSWORD_REUSED', message: 'x', details: { type: 'x' } }),
    );

    submit(STRONG);

    expect(await screen.findByText(en.auth.passwordReuseViolation)).toBeTruthy();
  });

  it("any other rejection -> the backend's own (translated) message", async () => {
    mockResetPassword.mockRejectedValue(
      rejectWith(400, { code: 'WEAK_PASSWORD', message: 'Ce mot de passe est trop faible.' }),
    );

    submit(STRONG);

    expect(await screen.findByText('Ce mot de passe est trop faible.')).toBeTruthy();
    // Not a refused link, so no "request a new link" offer.
    expect(screen.queryByRole('link', { name: en.auth.requestNewResetLink })).toBeNull();
  });

  it('no usable message (network failure, proxy page) -> the translated generic error', async () => {
    mockResetPassword.mockRejectedValue(rejectWith(502, '<html>Bad Gateway</html>'));

    submit(STRONG);

    await waitFor(() => expect(screen.getByText(en.auth.resetPasswordError)).toBeTruthy());
  });
});

describe('errors are announced, linked and focused', () => {
  it('a field rule: the field is invalid, described by its message, and focused', async () => {
    submit(STRONG, `${STRONG}x`);

    const message = await screen.findByText(en.auth.passwordMismatch);
    expect(message).toHaveAttribute('role', 'alert');
    expect(field('confirmPassword')).toHaveAttribute('aria-invalid', 'true');
    expect(field('confirmPassword')).toHaveAttribute('aria-describedby', message.id);
    expect(field('password')).not.toHaveAttribute('aria-invalid');
    await waitFor(() => expect(field('confirmPassword')).toHaveFocus());
  });

  it('the policy marks and focuses the new-password field', async () => {
    submit('abcdefghijkl');

    await screen.findByText(en.auth.passwordRequirements.replace('{min}', '12'));
    expect(field('password')).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(field('password')).toHaveFocus());
  });

  it('a refused link: the alert is focused and offers a new link', async () => {
    mockResetPassword.mockRejectedValue(
      rejectWith(400, { code: 'RESET_TOKEN_INVALID', message: 'Ce lien n’est plus valide.' }),
    );

    submit(STRONG);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ce lien n’est plus valide.');
    expect(within(alert).getByRole('link', { name: en.auth.requestNewResetLink })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
    await waitFor(() => expect(alert).toHaveFocus());
  });
});

describe('without a token in the URL', () => {
  it('shows the invalid-link state with a way to a new link, not a form', () => {
    setSearch('');
    renderForm();

    expect(screen.getByRole('heading', { name: en.auth.resetLinkInvalidTitle })).toBeTruthy();
    expect(screen.getByRole('link', { name: en.auth.requestNewResetLink })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
    expect(document.querySelector('form')).toBeNull();
    expect(mockResetPassword).not.toHaveBeenCalled();
  });
});

describe('the password toggles', () => {
  it('are in the Tab order, pressed when the password shows, with a translated name', () => {
    renderForm();
    const [toggle] = screen.getAllByRole('button', { name: en.common.showPassword });

    expect(toggle).not.toHaveAttribute('tabindex');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(field('password')).toHaveAttribute('type', 'password');

    fireEvent.click(toggle as HTMLElement);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(field('password')).toHaveAttribute('type', 'text');
    expect(field('confirmPassword')).toHaveAttribute('type', 'password');
  });
});

describe('the page chrome', () => {
  it('carries the language switcher and a translated back link', () => {
    renderForm();
    expect(
      screen.getByRole('button', {
        name: en.languageSwitcher.trigger.replace('{language}', 'English'),
      }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: en.auth.backToLogin })).toHaveAttribute(
      'href',
      '/login',
    );
  });
});

describe('after the password is reset', () => {
  it('the spent token leaves the URL, and the success stays on screen', async () => {
    mockResetPassword.mockResolvedValue({ data: { data: undefined } });
    submit(STRONG);

    expect(await screen.findByText(en.auth.resetPasswordSuccess)).toBeTruthy();
    expect(mockResetPassword).toHaveBeenCalledWith({ token: 'abc', newPassword: STRONG });
    await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith('/reset-password'));
    expect(mockRouterReplace).toHaveBeenCalledTimes(1);
  });

  it('with the token gone from the URL, it is still the success, not the invalid-link state', async () => {
    mockResetPassword.mockResolvedValue({ data: { data: undefined } });
    const ui = (
      <NextIntlClientProvider locale='en' messages={en}>
        <ResetPasswordForm />
      </NextIntlClientProvider>
    );
    const { rerender } = render(ui);
    fireEvent.change(field('password'), { target: { value: STRONG } });
    fireEvent.change(field('confirmPassword'), { target: { value: STRONG } });
    fireEvent.submit(field('password').form as HTMLFormElement);
    await screen.findByText(en.auth.resetPasswordSuccess);

    // What the router's replace does: the same page, rendered for the new URL.
    setSearch('');
    rerender(ui);

    expect(screen.getByText(en.auth.resetPasswordSuccess)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: en.auth.resetLinkInvalidTitle })).toBeNull();
  });

  it('a failure keeps the token in the URL', async () => {
    mockResetPassword.mockRejectedValue(rejectWith(500, {}));
    submit(STRONG);
    await screen.findByRole('alert');
    expect(mockRouterReplace).not.toHaveBeenCalled();
  });
});

describe('every way back to sign in replaces the page (a full load, no history entry)', () => {
  const originalLocation = window.location;
  const locationReplace = jest.fn();
  beforeEach(() => {
    locationReplace.mockReset();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        origin: 'http://localhost',
        protocol: 'http:',
        href: 'http://localhost/en/reset-password?token=abc',
        pathname: '/en/reset-password',
        search: '?token=abc',
        hash: '',
        replace: locationReplace,
      },
    });
  });
  afterAll(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('the back chevron at the top', () => {
    renderForm();
    const chevron = screen.getByRole('link', { name: en.auth.backToLogin });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    chevron.dispatchEvent(click);

    expect(locationReplace).toHaveBeenCalledWith('/en/login');
    expect(click.defaultPrevented).toBe(true);
  });

  it('the link under the form', () => {
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: en.auth.backToLogin }));
    expect(locationReplace).toHaveBeenCalledWith('/en/login');
  });
});
