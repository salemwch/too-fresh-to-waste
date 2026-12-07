/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import VerifyEmailPage from '../page';

jest.mock('@/services/auth.service', () => ({
  authService: { resendVerification: jest.fn(), verifyEmail: jest.fn() },
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/verify-email',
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
 * The HTML the server sends for /verify-email is what a phone paints before
 * any JavaScript. While the whole page read the token, that HTML was two
 * empty panels: the hero image, the LCP element, was requested only after
 * hydration. The token decides the outcome, so only the outcome waits for it.
 */
function serverHtml(): string {
  // React reports the bail-out it recovers from; that is the point here.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const html = renderToString(
    <NextIntlClientProvider locale='en' messages={en}>
      <VerifyEmailPage />
    </NextIntlClientProvider>,
  );
  error.mockRestore();
  return html;
}

describe('/verify-email server HTML', () => {
  it('carries the hero image, so the browser can fetch it before any script', () => {
    expect(serverHtml()).toMatch(/<img[^>]*hero-bg\.jpg/);
  });

  it('asks for the hero image ahead of the body: it is the LCP element', () => {
    expect(serverHtml()).toMatch(/<link[^>]*rel="preload"[^>]*as="image"[^>]*hero-bg\.jpg/);
  });

  it('carries the hero copy and the way home', () => {
    const html = serverHtml();

    expect(html).toContain(en.merchantSignup.heroTitle);
    expect(html).toContain(`aria-label="${en.auth.goHome}"`);
  });

  it('shows what every emailed link shows first: the link being checked', () => {
    const html = serverHtml();

    expect(html).toContain(en.auth.verifyEmailTitle);
    expect(html).toContain('aria-busy="true"');
    // No outcome is claimed before the token is read.
    expect(html).not.toContain(en.auth.verifyEmailFailedTitle);
    expect(html).not.toContain(en.auth.verifyEmailSuccessTitle);
  });

  it('leaves only the outcome to the client', () => {
    // React marks the boundary it gave up on with a client-render comment.
    expect(serverHtml().match(/<!--\$!-->/g) ?? []).toHaveLength(1);
  });
});
