/**
 * Every "go on" arrow on the marketing pages points toward the inline end: to
 * the right in English and French, to the left in Arabic. An arrow drawn
 * pointing right has to be mirrored under `rtl:` (DESIGN.md §12), and one that
 * slides on hover has to slide the other way there too.
 *
 * Rendered in Arabic from the real pages. jsdom has no `dir` styling, so this
 * reads the `rtl:` classes that do the mirroring in a browser. A right arrow is
 * found by what it draws (the two right-arrow paths the pages use, lucide's
 * ArrowRight) or by the `→` glyph, so a new one fails here until it mirrors.
 */
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../messages/ar.json';

import BlogPage from '../blog/page';
import CareersPage from '../careers/page';
import CompaniesPage from '../companies/page';
import ConsumerPage from '../consumer/page';
import EsgPage from '../esg/page';
import HumanityMissionPage from '../humanity-mission/page';
import LocationsPage from '../locations/page';
import MarketplaceBagPage from '../marketplace-surprise-bag/page';
import MissionDrivenPage from '../mission-driven/page';
import ParclessBagClient from '../parcless-bag/_components/ParclessBagClient';

import type { ComponentProps, ComponentType, ReactElement } from 'react';

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const messages = jest.requireActual<typeof import('../../../../messages/ar.json')>(
    '../../../../messages/ar.json',
  );
  return {
    setRequestLocale: () => undefined,
    getTranslations: async (opts?: string | { namespace?: string }) => {
      const namespace = typeof opts === 'string' ? opts : opts?.namespace;
      return Promise.resolve(
        intl.createTranslator({
          locale: 'ar',
          messages,
          ...(namespace ? { namespace: namespace as never } : {}),
        }),
      );
    },
  };
});
jest.mock('@/components/layout', () => ({ Header: () => null }));
// /humanity-mission reads its goals from the API; here it renders without them.
jest.mock('@/lib/public-api', () => ({
  fetchDonationGoals: jest.fn().mockResolvedValue([]),
}));
jest.mock('@/components/HashScrollHandler', () => ({ HashScrollHandler: () => null }));
jest.mock('@/components/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/',
}));

const params = { params: Promise.resolve({ locale: 'ar' }) };

/** The right-arrow shapes the pages draw: a shaft with a head on its right end. */
const RIGHT_ARROW_PATHS = ['M5 12h14M12 5l7 7-7 7', 'M17 8l4 4m0 0l-4 4m4-4H3'];
/** Mirrored in Arabic: turned half round, or flipped on its vertical axis. */
const MIRRORED = /(^|\s)rtl:(rotate-180|-scale-x-100)(\s|$)/;

type ServerPage = (props: typeof params) => Promise<ReactElement>;
const PAGES: ReadonlyArray<[string, ServerPage | ComponentType]> = [
  ['/blog', BlogPage],
  ['/careers', CareersPage],
  ['/companies', CompaniesPage],
  ['/consumer', ConsumerPage],
  ['/esg', EsgPage],
  ['/humanity-mission', HumanityMissionPage],
  ['/locations', LocationsPage],
  ['/marketplace-surprise-bag', MarketplaceBagPage],
  ['/mission-driven', MissionDrivenPage],
  ['/parcless-bag', ParclessBagClient],
];

const isAsync = (page: ServerPage | ComponentType): page is ServerPage =>
  page.constructor.name === 'AsyncFunction';

async function renderArabic(page: ServerPage | ComponentType) {
  const Page = page as ComponentType;
  const element = isAsync(page) ? await page(params) : <Page />;
  return render(
    <NextIntlClientProvider locale='ar' messages={ar}>
      {element}
    </NextIntlClientProvider>,
  );
}

/** Each right arrow on the page, as the element that would have to mirror. */
function rightArrows(container: HTMLElement): Element[] {
  const drawn = Array.from(container.querySelectorAll('svg')).filter(
    svg =>
      svg.classList.contains('lucide-arrow-right') ||
      Array.from(svg.querySelectorAll('path')).some(path =>
        RIGHT_ARROW_PATHS.includes(path.getAttribute('d') ?? ''),
      ),
  );
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const glyphs: Element[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.includes('→') && node.parentElement) glyphs.push(node.parentElement);
  }
  return [...drawn, ...glyphs];
}

describe.each(PAGES)('%s in Arabic', (_route, page) => {
  it('mirrors every right-pointing arrow so it points the way the page reads', async () => {
    const { container } = await renderArabic(page);
    const arrows = rightArrows(container);

    expect(arrows.length).toBeGreaterThan(0);
    arrows.forEach(arrow => expect(arrow.getAttribute('class') ?? '').toMatch(MIRRORED));
  });

  it('slides an arrow toward the inline end on hover in Arabic too', async () => {
    const { container } = await renderArabic(page);

    rightArrows(container).forEach(arrow => {
      const classes = (arrow.getAttribute('class') ?? '').split(/\s+/);
      const ltrSlide = classes.filter(name => /group-hover:translate-x-/.test(name));
      ltrSlide.forEach(name => {
        const rtlSlide = name.replace('group-hover:translate-x-', 'rtl:group-hover:-translate-x-');
        expect(classes).toContain(rtlSlide);
      });
    });
  });
});

it('the glyph `→` sits in its own element, so mirroring it never turns the words with it', async () => {
  for (const [, page] of PAGES) {
    const { container, unmount } = await renderArabic(page);
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.includes('→'))
        expect(node.parentElement?.textContent?.trim()).toBe('→');
    }
    unmount();
  }
});
