/**
 * The login page after hydration: where a successful sign-in goes, and the
 * notice that says why someone was sent here. The URL is read on submit and
 * inside the notice only, so the rest of the page prerenders
 * (`page.ssr.test.tsx`).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { UserRole } from '@foodwaste/shared';

import en from '../../../../../messages/en.json';
import LoginPage from '../page';

type GoogleLoginModule = typeof import('@/components/auth/google-login');
type MfaCodeFormModule = typeof import('@/components/auth/mfa-code-form');

const login = jest.fn();

jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ login }) }));
// Covered by google-login.test.tsx (it reads the switches through React Query);
// here it stands in for a Google sign-in that answers with a two-step challenge.
// Typed as the real module, so a stand-in that drifts from the real props
// (a renamed callback, a changed argument) fails `type-check`.
jest.mock('@/components/auth/google-login', (): GoogleLoginModule => ({
  GoogleLogin: ({ onMfaChallenge }: Parameters<GoogleLoginModule['GoogleLogin']>[0]) => (
    <button type='button' onClick={() => onMfaChallenge('google-challenge')}>
      Google stand-in
    </button>
  ),
}));
// Covered by mfa-code-form.test.tsx; here it shows which challenge it was given.
// Typed as the real module: a stale `onRestart(string)` stand-in once compiled
// against a hand-written props type and kept passing after the real one changed.
jest.mock('@/components/auth/mfa-code-form', (): MfaCodeFormModule => ({
  MfaCodeForm: ({ mfaToken, onRestart }: Parameters<MfaCodeFormModule['MfaCodeForm']>[0]) => (
    <div>
      <p>code step for {mfaToken}</p>
      <button
        type='button'
        onClick={() =>
          onRestart({ message: 'Your sign-in expired.', reference: 'Reference: ERR-31' })
        }
      >
        restart with reason
      </button>
      <button type='button' onClick={() => onRestart()}>
        restart
      </button>
    </div>
  ),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  // The page's language switcher.
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/login',
}));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const ORIGIN = 'http://localhost';
const START = `${ORIGIN}/en/login`;

/** jsdom cannot navigate, so the page's hard navigation is recorded here. */
let navigatedTo: string | null = null;

function openAt(search: string) {
  navigatedTo = null;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: ORIGIN,
      search,
      get href() {
        return START;
      },
      set href(destination: string) {
        navigatedTo = destination;
      },
    },
  });
}

function renderPage() {
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <LoginPage />
    </NextIntlClientProvider>,
  );
}

async function signIn() {
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'a@b.tn' } });
  fireEvent.change(screen.getByLabelText(/password/i, { selector: 'input' }), {
    target: { value: 'secret' },
  });
  fireEvent.click(screen.getByRole('button', { name: en.auth.loginButton }));
  await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
}

const originalLocation = window.location;

beforeEach(() => {
  login.mockReset();
});

afterAll(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

describe('after a successful sign-in', () => {
  it.each([
    [UserRole.ADMIN, '/en/admin/dashboard'],
    [UserRole.MODERATOR, '/en/admin/dashboard'],
    [UserRole.MERCHANT, '/en/merchant/dashboard'],
    [UserRole.LOCATION_MANAGER, '/en/merchant/dashboard'],
    [UserRole.CONSUMER, '/en'],
  ])('a %s with no callback goes to %s', async (role, destination) => {
    openAt('');
    login.mockResolvedValue({ user: { role } });
    renderPage();

    await signIn();

    await waitFor(() => expect(navigatedTo).toBe(destination));
  });

  it('stays busy until the page is replaced, so the form cannot be sent twice', async () => {
    openAt('');
    login.mockResolvedValue({ user: { role: UserRole.CONSUMER } });
    renderPage();

    await signIn();

    await waitFor(() => expect(navigatedTo).toBe('/en'));
    // The hard navigation takes a moment to unload the page: still submitting.
    expect(screen.getByRole('button', { name: en.auth.loginButton })).toBeDisabled();
    expect(screen.getByLabelText(/email/i)).toBeDisabled();

    // Back restores this page from the back/forward cache: usable again.
    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(restored);
    });
    expect(screen.getByRole('button', { name: en.auth.loginButton })).toBeEnabled();
  });

  it('goes back to the page that sent them, query and all', async () => {
    openAt(`?callbackUrl=${encodeURIComponent('/en/merchant/orders?status=pending')}`);
    login.mockResolvedValue({ user: { role: UserRole.MERCHANT } });
    renderPage();

    await signIn();

    await waitFor(() => expect(navigatedTo).toBe('/en/merchant/orders?status=pending'));
  });

  it.each(['https://evil.example/en', '//evil.example', '/\\evil.example'])(
    'ignores a callback off this site (%s) and uses the role default',
    async raw => {
      openAt(`?callbackUrl=${encodeURIComponent(raw)}`);
      login.mockResolvedValue({ user: { role: UserRole.MERCHANT } });
      renderPage();

      await signIn();

      await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
    },
  );
});

describe('when sign-in fails', () => {
  it('stays on the page and says why', async () => {
    openAt('');
    login.mockRejectedValue(new Error('offline'));
    renderPage();

    await signIn();

    expect(await screen.findByText(en.auth.networkError)).toBeInTheDocument();
    expect(navigatedTo).toBeNull();
  });
});

describe('the notice from the URL', () => {
  it('says why they were sent here', async () => {
    openAt('?reason=expired');
    renderPage();

    expect(await screen.findByRole('status')).toHaveTextContent(en.auth.loginNotice.expired);
  });

  it('shows nothing for a reason that is not ours', () => {
    openAt('?reason=hacked');
    renderPage();

    expect(screen.queryByRole('status')).toBeNull();
  });

  it('gives way to the sign-in error, so only one message shows', async () => {
    openAt('?reason=expired');
    login.mockRejectedValue(new Error('offline'));
    renderPage();
    await screen.findByRole('status');

    await signIn();

    expect(await screen.findByText(en.auth.networkError)).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a failed sign-in, for keyboard and screen-reader users', () => {
  const rejected = (status: number, data: unknown) =>
    Object.assign(new Error('rejected'), { response: { status, data } });

  it('announces the message, focuses it, and marks both fields when the credentials are refused', async () => {
    openAt('');
    login.mockRejectedValue(
      rejected(401, { code: 'INVALID_CREDENTIALS', message: 'Email ou mot de passe incorrect.' }),
    );
    renderPage();

    await signIn();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Email ou mot de passe incorrect.');
    await waitFor(() => expect(alert).toHaveFocus());
    for (const input of [
      screen.getByLabelText(/email/i),
      screen.getByLabelText(/password/i, { selector: 'input' }),
    ]) {
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', alert.id);
    }
  });

  it('a network failure is not the fields’ fault: announced and focused, fields left valid', async () => {
    openAt('');
    login.mockRejectedValue(new Error('offline'));
    renderPage();

    await signIn();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.auth.networkError);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.getByLabelText(/email/i)).not.toHaveAttribute('aria-invalid');
  });
});

describe('the page controls', () => {
  it('the password toggle is reachable, pressed when shown, and named in the page language', () => {
    openAt('');
    renderPage();
    const toggle = screen.getByRole('button', { name: en.common.showPassword });
    const input = screen.getByLabelText(/password/i, { selector: 'input' });

    expect(toggle).not.toHaveAttribute('tabindex');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveAttribute('type', 'text');
  });

  it('carries its own language switcher and a translated way home', () => {
    openAt('');
    renderPage();
    expect(
      screen.getByRole('button', {
        name: en.languageSwitcher.trigger.replace('{language}', 'English'),
      }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: en.auth.goHome })).toHaveAttribute('href', '/');
  });
});

describe('an account with two-step verification on', () => {
  const challenge = {
    success: true,
    requiresMFA: true,
    mfaToken: 'password-challenge',
    user: { role: UserRole.ADMIN },
  };

  it('a password sign-in asks for the code instead of navigating', async () => {
    openAt('');
    login.mockResolvedValue(challenge);
    renderPage();

    await signIn();

    expect(await screen.findByText('code step for password-challenge')).toBeInTheDocument();
    expect(navigatedTo).toBeNull();
    expect(screen.queryByRole('button', { name: en.auth.loginButton })).toBeNull();
  });

  it('a Google sign-in asks for the code the same way', async () => {
    openAt('');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Google stand-in' }));

    expect(await screen.findByText('code step for google-challenge')).toBeInTheDocument();
    expect(navigatedTo).toBeNull();
  });

  it('back from the code step: the form again, password cleared, the reason shown and focused', async () => {
    openAt('');
    login.mockResolvedValue(challenge);
    renderPage();
    await signIn();
    fireEvent.click(await screen.findByRole('button', { name: 'restart with reason' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your sign-in expired.');
    expect(alert).toHaveTextContent('Reference: ERR-31');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.getByLabelText(/password/i, { selector: 'input' })).toHaveValue('');
    expect(screen.getByLabelText(/email/i)).toHaveValue('a@b.tn');
  });

  it('"Back to sign in" with no reason shows no message', async () => {
    openAt('');
    login.mockResolvedValue(challenge);
    renderPage();
    await signIn();
    fireEvent.click(await screen.findByRole('button', { name: 'restart' }));

    expect(await screen.findByRole('button', { name: en.auth.loginButton })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Back restoring the page from the cache returns to the sign-in form: that challenge is spent', async () => {
    openAt('');
    login.mockResolvedValue(challenge);
    renderPage();
    await signIn();
    await screen.findByText('code step for password-challenge');

    act(() => {
      const event = new Event('pageshow') as PageTransitionEvent;
      Object.defineProperty(event, 'persisted', { value: true });
      window.dispatchEvent(event);
    });

    expect(await screen.findByRole('button', { name: en.auth.loginButton })).toBeEnabled();
    expect(screen.queryByText(/code step for/)).toBeNull();
  });
});
