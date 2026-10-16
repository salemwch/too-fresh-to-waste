/**
 * The heroes wall is linked from the site's header (the About menu) and its
 * footer, the two places every marketing page shares. A sitemap entry alone
 * leaves a page orphaned (.claude/rules/seo.md, rule 10); these links are what
 * let a visitor, and a crawler, reach it from anywhere.
 *
 * Rendered from the real locale files and found by the label a visitor reads,
 * so a missing or untranslated key fails here rather than showing a raw path.
 * That every header and footer href is a real page is checked for all of them
 * in registration-chains.test.ts.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';

import Footer from '../Footer';
import Header from '../Header';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  usePathname: () => '/',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('next/navigation', () => ({ usePathname: () => '/fr' }));

const MESSAGES = { en, fr, ar } as const;

// The header scrolls to the top on mount, which jsdom does not implement.
beforeAll(() => {
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: jest.fn() });
});

const renderIn = (locale: keyof typeof MESSAGES, ui: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {ui}
    </NextIntlClientProvider>,
  );

describe.each(['en', 'fr', 'ar'] as const)('the heroes wall link (%s)', locale => {
  const m = MESSAGES[locale];

  it('sits in the footer, with the other content links', () => {
    renderIn(locale, <Footer />);

    const link = screen.getByRole('link', { name: m.footer.sections.support.heroes });
    expect(link).toHaveAttribute('href', '/heroes');
    // In the same list as the blog, not loose somewhere in the footer.
    const list = link.closest('ul') as HTMLElement;
    expect(within(list).getByRole('link', { name: m.footer.sections.support.blog })).toBeTruthy();
  });

  it('sits in the header About menu, under "About us"', () => {
    renderIn(locale, <Header />);

    // The mobile menu renders every menu's links; the desktop one only on hover.
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('button', { name: m.header.nav.whyChooseUs }));

    const link = screen.getByRole('link', {
      name: m.header.dropdown.about.sections.aboutUs.links.heroes,
    });
    expect(link).toHaveAttribute('href', '/heroes');
    const section = link.parentElement as HTMLElement;
    expect(within(section).getByText(m.header.dropdown.about.sections.aboutUs.title)).toBeTruthy();
  });
});
