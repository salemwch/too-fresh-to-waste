/**
 * Loops that never end stop for a reader who asked for less motion (DESIGN.md
 * §8.3 rule 3, §11.6: "disable parallax, marquees and float loops entirely").
 * Rendered from the real pages, so a ticker or a floating mark added later
 * without the guard fails here.
 *
 * Jest has no media queries, so this reads the variant classes that carry the
 * rule; `motion-reduce:` is Tailwind's `@media (prefers-reduced-motion: reduce)`.
 * A loop written as an inline `style` or in a page's own <style> has no such
 * class, so the last test looks for those too: /parcless-bag had both.
 */
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '../../../../messages/en.json';

import ConsumerPage from '../consumer/page';
import FoodWasteFactsPage from '../food-waste-facts/page';
import HumanityMissionPage from '../humanity-mission/page';
import MarketplaceBagPage from '../marketplace-surprise-bag/page';
import ParclessBagPage from '../parcless-bag/page';
import PartnersPage from '../partners/page';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const messages = jest.requireActual<typeof import('../../../../messages/en.json')>(
    '../../../../messages/en.json',
  );
  return {
    setRequestLocale: () => undefined,
    getTranslations: async (opts?: string | { namespace?: string }) => {
      const namespace = typeof opts === 'string' ? opts : opts?.namespace;
      return Promise.resolve(
        intl.createTranslator({
          locale: 'en',
          messages,
          ...(namespace ? { namespace: namespace as never } : {}),
        }),
      );
    },
  };
});
jest.mock('@/components/layout', () => ({ Header: () => null }));
jest.mock('@/components/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const params = { params: Promise.resolve({ locale: 'en' }) };

const renderPage = (page: ReactElement) =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      {page}
    </NextIntlClientProvider>,
  );

/** Every element running one of the endless loops. */
const LOOPS = '[class*="animate-marquee-fw"], [class*="animate-float"]';

const TICKER_PAGES = [
  ['/consumer', ConsumerPage, en.consumer.ticker],
  ['/food-waste-facts', FoodWasteFactsPage, en.foodWasteFacts.ticker],
  ['/marketplace-surprise-bag', MarketplaceBagPage, en.marketplaceBag.ticker],
  ['/partners', PartnersPage, en.partners.ticker],
  ['/parcless-bag', ParclessBagPage, en.parclessBag.marquee.items],
] as const;

describe.each(TICKER_PAGES)('%s ticker', (_route, Page, lines) => {
  it('stops under reduced motion', async () => {
    const { container } = renderPage(await Page(params));
    const tracks = container.querySelectorAll('[class*="animate-marquee-fw"]');

    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toHaveClass('motion-reduce:animate-none');
  });

  it('when still, shows every line once, wrapped, instead of cutting them off at the edge', async () => {
    const { container } = renderPage(await Page(params));
    const [first, second] = Array.from(container.querySelectorAll('[data-marquee-copy]'));

    expect(first).toHaveClass('motion-reduce:flex-wrap');
    expect(first).not.toHaveClass('motion-reduce:hidden');
    lines.forEach(line => expect(first).toHaveTextContent(line));
    // The loop's second copy only fills the seam: hidden when still, and never read out.
    expect(second).toHaveClass('motion-reduce:hidden');
    expect(second).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('/humanity-mission', () => {
  it('stops every floating heart under reduced motion', async () => {
    const { container } = renderPage(await HumanityMissionPage(params));
    const floats = Array.from(container.querySelectorAll('[class*="animate-float"]'));

    expect(floats).toHaveLength(6);
    floats.forEach(heart => expect(heart).toHaveClass('motion-reduce:animate-none'));
  });
});

describe('/parcless-bag', () => {
  it('stops its floating badge under reduced motion', async () => {
    const { container } = renderPage(await ParclessBagPage(params));
    const floats = Array.from(container.querySelectorAll('[class*="animate-float"]'));

    expect(floats).toHaveLength(1);
    expect(floats[0]).toHaveClass('motion-reduce:animate-none');
  });
});

const PAGES = [...TICKER_PAGES.map(([, Page]) => Page), HumanityMissionPage];

it('no loop on these pages is left without the guard', async () => {
  for (const Page of PAGES) {
    const { container, unmount } = renderPage(await Page(params));
    container
      .querySelectorAll(LOOPS)
      .forEach(el => expect(el).toHaveClass('motion-reduce:animate-none'));
    unmount();
  }
});

it('no page runs a loop the guard cannot see: in an inline style, or in its own <style>', async () => {
  for (const Page of PAGES) {
    const { container, unmount } = renderPage(await Page(params));
    const inline = Array.from(container.querySelectorAll('[style]'), el =>
      el.getAttribute('style'),
    );
    const local = Array.from(container.querySelectorAll('style'), el => el.textContent);

    // An endless animation says "infinite"; a page-local @keyframes is only
    // ever used by an inline style or a page-local class, which no variant guards.
    expect(inline.filter(style => /infinite/i.test(style ?? ''))).toEqual([]);
    expect(local.filter(css => /infinite/i.test(css ?? ''))).toEqual([]);
    unmount();
  }
});
