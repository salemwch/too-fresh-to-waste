/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import LoginPage from '../page';

jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ login: jest.fn() }) }));
// Covered by google-login.test.tsx; it reads the switches through React Query.
jest.mock('@/components/auth/google-login', () => ({ GoogleLogin: () => null }));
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
// What Next does while prerendering: `useSearchParams` throws, and React
// renders the closest Suspense fallback in its place, leaving that subtree to
// the client (next/dist/docs, use-search-params.md, "Prerendering").
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => {
    throw new Error('Bail out to client-side rendering: useSearchParams()');
  },
}));

/**
 * The HTML the server sends for /login is what a phone paints before any
 * JavaScript. When the whole page read the URL, that HTML was an empty
 * fallback: the hero image (the LCP element) was requested only after
 * hydration, at 5.4 s on a throttled phone, and the form was not there to
 * type into (Lighthouse, 2026-10-27).
 */
function serverHtml(): string {
  // React reports the bail-out it recovers from; that is the point here.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const html = renderToString(
    <NextIntlClientProvider locale='en' messages={en}>
      <LoginPage />
    </NextIntlClientProvider>,
  );
  error.mockRestore();
  return html;
}

describe('/login server HTML', () => {
  it('carries the hero image, so the browser can fetch it before any script', () => {
    expect(serverHtml()).toMatch(/<img[^>]*hero-bg\.jpg/);
  });

  it('asks for the hero image ahead of the body: it is the LCP element', () => {
    expect(serverHtml()).toMatch(/<link[^>]*rel="preload"[^>]*as="image"[^>]*hero-bg\.jpg/);
  });

  it('carries the sign-in form with both fields and the button', () => {
    const html = serverHtml();

    expect(html).toContain('<form');
    expect(html).toMatch(/<input[^>]*id="email"/);
    expect(html).toMatch(/<input[^>]*id="password"/);
    expect(html).toContain(en.auth.loginButton);
  });

  it('carries the hero copy', () => {
    expect(serverHtml()).toContain(en.merchantSignup.heroTitle);
  });

  it('leaves only the URL notice to the client', () => {
    const html = serverHtml();

    expect(html).not.toContain('role="status"');
    // React marks the boundary it gave up on with a client-render comment.
    expect(html.match(/<!--\$!-->/g) ?? []).toHaveLength(1);
  });
});
