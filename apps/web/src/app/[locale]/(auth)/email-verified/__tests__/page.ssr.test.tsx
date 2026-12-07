/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import EmailVerifiedPage from '../page';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRedirectRouter: () => ({ replace: jest.fn() }),
}));
jest.mock('@/services/auth.service', () => ({ authService: { getProfile: jest.fn() } }));
jest.mock('@/lib/auth', () => ({
  useAuthStore: (select: (s: { setUser: () => void; setAuthenticated: () => void }) => unknown) =>
    select({ setUser: () => undefined, setAuthenticated: () => undefined }),
}));
// What Next does while prerendering: `useSearchParams` throws, and React
// renders the closest Suspense fallback in its place, leaving that subtree to
// the client (next/dist/docs, use-search-params.md, "Prerendering").
jest.mock('next/navigation', () => ({
  useSearchParams: () => {
    throw new Error('Bail out to client-side rendering: useSearchParams()');
  },
}));

/**
 * /email-verified has no hero and no form: the backend sends a verified user
 * here with `?status=success` and the page reads the session, then leaves for
 * the dashboard. What it shows meanwhile is the dashboard skeleton, which is
 * also its Suspense fallback, so the server HTML already paints exactly what
 * the success path paints first. Only `?status=error` shows something else
 * (the failure card), and that is decided by the URL.
 */
function serverHtml(): string {
  // React reports the bail-out it recovers from; that is the point here.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const html = renderToString(
    <NextIntlClientProvider locale='en' messages={en}>
      <EmailVerifiedPage />
    </NextIntlClientProvider>,
  );
  error.mockRestore();
  return html;
}

describe('/email-verified server HTML', () => {
  it('paints the dashboard skeleton the success path shows, in its <main> landmark', () => {
    const html = serverHtml();

    expect(html).toMatch(/<main[^>]*>/);
    expect(html).toContain('animate-pulse');
  });

  it('claims no outcome before the URL is read', () => {
    expect(serverHtml()).not.toContain(en.auth.verifyFailedTitle);
  });

  it('leaves only the status-dependent part to the client', () => {
    // React marks the boundary it gave up on with a client-render comment.
    expect(serverHtml().match(/<!--\$!-->/g) ?? []).toHaveLength(1);
  });
});
