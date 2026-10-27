/**
 * The login page after hydration: where a successful sign-in goes, and the
 * notice that says why someone was sent here. The URL is read on submit and
 * inside the notice only, so the rest of the page prerenders
 * (`page.ssr.test.tsx`).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { UserRole } from '@foodwaste/shared';

import en from '../../../../../messages/en.json';
import LoginPage from '../page';

const login = jest.fn();

jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ login }) }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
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
