/**
 * The second round of hand-made touches that live in shared components
 * (DESIGN.md §19-E37), and the CSS-module moves made beside them, rendered
 * from the real locale files.
 *
 * The CSS modules: Jest maps each class to its own name, so these check that
 * the element still carries the module class. Dropping it from a className
 * would silently restore the old look (and, for Section 5, the wrong font).
 */
import { act, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import { useAppLaunchModal } from '@/lib/app-launch-modal.store';
import Footer from '@/components/layout/Footer';
import { AppLaunchModal } from '../AppLaunchModal';
import InfiniteMarquee from '../InfiniteMarquee';
import Section3Animated from '../Section3Animated';
import Section5 from '../Section5';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  usePathname: () => '/',
}));

const MESSAGES = { en, fr, ar } as const;

const renderIn = (locale: keyof typeof MESSAGES, ui: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {ui}
    </NextIntlClientProvider>,
  );

describe.each(['en', 'fr', 'ar'] as const)('round two (%s)', locale => {
  const m = MESSAGES[locale];

  it('Section 3 draws only the two sparks by its bag, no ring round it', () => {
    // The pen loop round the bag (round two) was taken out at the owner's
    // request on 2026-10-16; the sparks are the section's only marks.
    const { container } = renderIn(locale, <Section3Animated />);
    const kinds = Array.from(container.querySelectorAll('[data-mark]'), el =>
      el.getAttribute('data-mark'),
    );

    expect(kinds).toEqual(['spark', 'spark']);
  });

  it('the launch popup writes "soon" by its phone, drawn when it opens', () => {
    renderIn(locale, <AppLaunchModal />);
    act(() => useAppLaunchModal.getState().open());

    const dialog = screen.getByRole('dialog');
    const note = within(dialog).getByText(m.appLaunchModal.note).closest('[data-mark="note"]');
    expect(note).toHaveAttribute('aria-hidden', 'true');
    expect(note?.querySelector('[data-mark="arrow"]')).toHaveClass('hd-play-load');
    act(() => useAppLaunchModal.getState().close());
  });

  it('the footer signs off where the product is made, as text people can read', () => {
    renderIn(locale, <Footer />);
    const signature = screen.getByText(m.footer.madeIn);

    expect(signature).toHaveClass('font-annotation');
    expect(signature.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('Section 5 keeps its module classes, and the strip beside it renders hydration-safe', () => {
    const { container } = renderIn(
      locale,
      <>
        <Section5 />
        <InfiniteMarquee />
      </>,
    );

    expect(container.querySelector('section#faq')).toHaveClass('faq');
    expect(container.querySelectorAll('#faq .answer').length).toBeGreaterThan(0);
    // The strip's scroll-row module (`.track`) went with the scroller: it wraps
    // now (infinite-marquee.test.tsx). No styled-jsx class left anywhere
    // either: those broke hydration.
    expect(container.querySelector('[class*="jsx-"]')).toBeNull();
  });
});
