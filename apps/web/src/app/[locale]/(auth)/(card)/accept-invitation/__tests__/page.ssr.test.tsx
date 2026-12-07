/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../../../messages/en.json';
import AuthCardLayout from '../../layout';
import AcceptInvitationPage from '../page';

jest.mock('next-intl/server', () => ({ setRequestLocale: () => undefined }));
jest.mock('@/services/organization.service', () => ({
  organizationService: { verifyInvitation: jest.fn(), acceptInvitation: jest.fn() },
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/accept-invitation',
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
 * /accept-invitation has no hero image. Its chrome (logo, language switcher,
 * footer) is the (card) layout, a Server Component, so it is in the server
 * HTML whatever the page does. Everything the page itself shows depends on the
 * token: none is an error, one is checked against the API before the form
 * (which names the organisation) can be drawn. So the page's own part is the
 * one thing left to the client, and what the server sends in its place is
 * what a link with a token shows first: the busy spinner.
 */
async function serverHtml(): Promise<string> {
  const ui = await AuthCardLayout({
    children: <AcceptInvitationPage />,
    params: Promise.resolve({ locale: 'en' }),
  });
  // React reports the bail-out it recovers from; that is the point here.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const html = renderToString(
    <NextIntlClientProvider locale='en' messages={en}>
      {ui}
    </NextIntlClientProvider>,
  );
  error.mockRestore();
  return html;
}

describe('/accept-invitation server HTML', () => {
  it('carries the chrome: the logo, the language switcher and the footer', async () => {
    const html = await serverHtml();

    expect(html).toMatch(/<img[^>]*green-header-center\.png/);
    expect(html).toContain(en.languageSwitcher.trigger.replace('{language}', 'English'));
    expect(html).toContain('<footer');
  });

  it('shows what a link with a token shows first: the invitation being checked', async () => {
    const html = await serverHtml();

    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain(en.auth.acceptInvitation.errorTitle);
  });

  it('leaves only the token-dependent page to the client', async () => {
    // React marks the boundary it gave up on with a client-render comment.
    expect((await serverHtml()).match(/<!--\$!-->/g) ?? []).toHaveLength(1);
  });
});
