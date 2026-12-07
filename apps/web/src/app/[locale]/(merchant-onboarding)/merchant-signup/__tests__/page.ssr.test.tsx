/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../messages/en.json';
import MerchantSignupPage from '../page';

let mockGoogleConfigured = true;

jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ register: jest.fn() }) }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
// What Next does while prerendering: `useSearchParams` throws, and React
// renders the closest Suspense fallback in its place, leaving that subtree to
// the client (next/dist/docs, use-search-params.md, "Prerendering").
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useSearchParams: () => {
    throw new Error('Bail out to client-side rendering: useSearchParams()');
  },
}));
jest.mock('@/components/auth/google-sign-in-config', () => ({
  ...jest.requireActual('@/components/auth/google-sign-in-config'),
  isGoogleSignInConfigured: () => mockGoogleConfigured,
}));
// Google's button loads after the page (`ssr: false`); its own test covers it.
jest.mock('@/components/auth/lazy-google-sign-in-button', () => ({
  LazyGoogleSignInButton: () => null,
}));
// Loads the Maps script on the client; covered by its own tests.
jest.mock('@/components/merchant-signup/business-search-autocomplete', () => ({
  BusinessSearchAutocomplete: () => <input id='business-search' />,
}));

const m = en.merchantSignup;

/**
 * The HTML the server sends for /merchant-signup is what a phone paints
 * before any JavaScript. While the whole page read the URL (for `?ref=`, a
 * value sent only with the form), that HTML was a centred spinner: the hero
 * image, the LCP element, was requested only after hydration, and nothing of
 * the sign-up could be read.
 */
function serverHtml(): string {
  // React reports a bail-out it recovers from; the assertions say whether one happened.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const html = renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale='en' messages={en}>
        <MerchantSignupPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  error.mockRestore();
  return html;
}

beforeEach(() => {
  mockGoogleConfigured = true;
});

describe('/merchant-signup server HTML', () => {
  it('carries the hero image, so the browser can fetch it before any script', () => {
    expect(serverHtml()).toMatch(/<img[^>]*hero-bg\.jpg/);
  });

  it('asks for the hero image ahead of the body: it is the LCP element', () => {
    expect(serverHtml()).toMatch(/<link[^>]*rel="preload"[^>]*as="image"[^>]*hero-bg\.jpg/);
  });

  it('carries the hero copy', () => {
    expect(serverHtml()).toContain(m.heroTitle);
  });

  it('with Google offered, carries the choice and the email way in', () => {
    const html = serverHtml();

    expect(html).toContain(m.identityTitle);
    expect(html).toContain(m.useEmailInstead);
    expect(html).toContain('href="/login"');
  });

  it('without Google, carries the first step of the email path', () => {
    mockGoogleConfigured = false;
    const html = serverHtml();

    expect(html).toContain(m.step1Title);
    expect(html).toMatch(/<input[^>]*id="business-search"/);
    expect(html).not.toContain(m.identityTitle);
  });

  it('leaves nothing to the client: the referral code is read on submit', () => {
    // React marks a boundary it gave up on with a client-render comment.
    expect(serverHtml()).not.toContain('<!--$!-->');
  });
});
