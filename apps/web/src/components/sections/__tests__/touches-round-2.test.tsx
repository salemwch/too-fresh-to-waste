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

  it('Section 3 draws the cycle once, behind the cards, from xl only', () => {
    const { container } = renderIn(locale, <Section3Animated />);
    const loops = container.querySelectorAll('[data-mark="loop"]');

    expect(loops).toHaveLength(1);
    const loop = loops[0] as SVGElement;
    expect(loop).toHaveAttribute('aria-hidden', 'true');
    expect(loop).toHaveClass('hidden', 'xl:block', 'hd-play-reveal');
    // First in the grid, so it paints under the cards and the bag.
    expect(loop.parentElement?.firstElementChild).toBe(loop);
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

  it('Section 5 and the marquee keep their module classes', () => {
    const { container } = renderIn(
      locale,
      <>
        <Section5 />
        <InfiniteMarquee />
      </>,
    );

    expect(container.querySelector('section#faq')).toHaveClass('faq');
    expect(container.querySelectorAll('#faq .answer').length).toBeGreaterThan(0);
    expect(container.querySelector('.track')).not.toBeNull();
    // No styled-jsx class left anywhere: those broke hydration.
    expect(container.querySelector('[class*="jsx-"]')).toBeNull();
  });
});
