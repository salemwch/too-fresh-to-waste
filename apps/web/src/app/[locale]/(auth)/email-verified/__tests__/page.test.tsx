/**
 * /email-verified with `status=error`: the failure card sits in a `<main>`
 * landmark, like the skeleton of the success path. The (auth) layout no
 * longer draws a `<main>` around its pages, so a screen reader's "jump to
 * main" found nothing on this one.
 */
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import EmailVerifiedPage from '../page';

let mockSearch = 'status=error';
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearch),
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const mockGetProfile = jest.fn();
jest.mock('@/services/auth.service', () => ({
  authService: { getProfile: (...args: unknown[]) => mockGetProfile(...args) },
}));
jest.mock('@/lib/auth', () => ({
  useAuthStore: (select: (s: { setUser: () => void; setAuthenticated: () => void }) => unknown) =>
    select({ setUser: () => undefined, setAuthenticated: () => undefined }),
}));

beforeEach(() => {
  mockSearch = 'status=error';
  mockReplace.mockReset();
  mockGetProfile.mockReset().mockReturnValue(new Promise(() => undefined));
});

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <EmailVerifiedPage />
    </NextIntlClientProvider>,
  );

it('the failure is inside the main landmark, with its heading and the way back', () => {
  renderPage();
  const main = screen.getByRole('main');
  expect(
    within(main).getByRole('heading', { level: 1, name: en.auth.verifyFailedTitle }),
  ).toBeTruthy();
  expect(within(main).getByRole('link', { name: en.auth.backToLogin })).toHaveAttribute(
    'href',
    '/login',
  );
  expect(mockGetProfile).not.toHaveBeenCalled();
});

it('the success path shows its skeleton in a main landmark too', () => {
  mockSearch = 'status=success';
  renderPage();
  expect(screen.getByRole('main')).toBeTruthy();
  expect(mockGetProfile).toHaveBeenCalledTimes(1);
});
