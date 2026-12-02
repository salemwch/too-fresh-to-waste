/**
 * The (auth) shell.
 *
 * Login, forgot, reset and verify draw a full-screen layout of their own. The
 * (auth) layout used to draw a logo link and a language switcher underneath
 * them: invisible, but still in the Tab order. The layout now draws no chrome;
 * the card pages (accept-invitation) get that header from their own group.
 *
 * And the group's error page offers a way out, not only a retry (§15.4).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../messages/en.json';
import fr from '../../../../messages/fr.json';
import AuthCardLayout from '../(card)/layout';
import AuthError from '../error';
import AuthLayout from '../layout';

jest.mock('next-intl/server', () => ({
  getMessages: async () => (await import('../../../../messages/en.json')).default,
  setRequestLocale: () => undefined,
}));
jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/accept-invitation',
}));

const params = Promise.resolve({ locale: 'en' });

describe('the (auth) layout', () => {
  it('wraps the page in its messages and nothing else: no header, no link, no switcher', async () => {
    const page = <p>page</p>;
    const ui = await AuthLayout({ children: page, params });

    // Rendering it needs the server build of the provider (it reads the
    // locale on the server); its element tree says the same thing directly.
    expect(ui.type).toBe(NextIntlClientProvider);
    expect(ui.props.children).toBe(page);
    expect(Object.keys(ui.props.messages as object).sort()).toEqual(
      ['auth', 'common', 'dialog', 'languageSwitcher', 'merchantSignup'].sort(),
    );
  });
});

describe('the (card) layout', () => {
  it('gives its pages the visible header with the logo and a working language switcher', async () => {
    const ui = await AuthCardLayout({ children: <p>card</p>, params });
    render(
      <NextIntlClientProvider locale='en' messages={en}>
        {ui}
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Too Fresh To Waste' })).toHaveAttribute('href', '/');
    expect(
      screen.getByRole('button', {
        name: en.languageSwitcher.trigger.replace('{language}', 'English'),
      }),
    ).toBeTruthy();
    expect(screen.getByRole('main')).toHaveTextContent('card');
  });
});

describe('the (auth) error page', () => {
  it.each([
    ['en', en],
    ['fr', fr],
  ] as const)('is translated and offers retry, sign in and home (%s)', (locale, m) => {
    const reset = jest.fn();
    render(
      <NextIntlClientProvider locale={locale} messages={m}>
        <AuthError error={new Error('boom')} reset={reset} />
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole('heading', { name: m.auth.errorPage.title })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: m.auth.errorPage.retry }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: m.auth.errorPage.login })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(screen.getByRole('link', { name: m.auth.errorPage.home })).toHaveAttribute('href', '/');
  });
});
