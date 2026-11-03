/**
 * The hand-drawn touches that live inside server pages (DESIGN.md §19-E37),
 * rendered for real from the locale files in en / fr / ar.
 *
 * handdrawn-tags.test.ts proves each message carries its tag. This proves the
 * other half: the page hands that tag to a mark. Rename the handler on one side
 * and `t.rich` prints the words with no mark, which nothing else in Jest sees
 * (tests/visual/handdrawn.spec.ts does, but only when it is run by hand).
 */
import { render, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../messages/ar.json';
import en from '../../../../messages/en.json';
import fr from '../../../../messages/fr.json';

import UnknownMarketingPath from '../[...rest]/page';
import CareersPage from '../careers/page';
import BlogPage from '../blog/page';
import CompaniesPage from '../companies/page';
import ContactPage from '../contact/page';
import ConsumerPage from '../consumer/page';
import DreamClient from '../dream/_components/DreamClient';
import EsgPage from '../esg/page';
import CityPage from '../locations/[city]/page';
import FoodWasteFactsPage from '../food-waste-facts/page';
import HowToCollectPage from '../how-to-collect/page';
import LocationsPage from '../locations/page';
import MarketplaceBagPage from '../marketplace-surprise-bag/page';
import MarketingNotFound from '../not-found';
import PartnersPage from '../partners/page';
import HomePage, { generateMetadata as generateHomeMetadata } from '../page';

import type { ComponentProps, ReactElement } from 'react';

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

/** The request locale, for calls that do not pass one (the 404 has no params). */
let mockLocale: Locale = 'en';

jest.mock('next-intl/server', () => {
  const intl = jest.requireActual<typeof import('next-intl')>('next-intl');
  const all = { en, fr, ar };
  return {
    setRequestLocale: () => undefined,
    getTranslations: async (opts?: string | { locale?: Locale; namespace?: string }) => {
      const o = typeof opts === 'string' ? { namespace: opts } : (opts ?? {});
      const locale = o.locale ?? mockLocale;
      const t = intl.createTranslator({
        locale,
        messages: all[locale],
        ...(o.namespace ? { namespace: o.namespace as never } : {}),
      });
      return Promise.resolve(t);
    },
  };
});

jest.mock('@/components/layout', () => ({ Header: () => null }));

// The homepage's data sections: their own suites cover them. Only the hero is under test.
jest.mock('@/components/sections', () => {
  const none = () => null;
  return {
    Section2: none,
    Section3Animated: none,
    Section4: none,
    Section5: none,
    InfiniteMarquee: none,
    AudienceSplit: none,
    Rewards: none,
    RolloutMap: none,
  };
});
// /dream's proof row reads live figures; the marks do not depend on them.
jest.mock('@/hooks/use-public', () => ({
  ...jest.requireActual<object>('@/hooks/use-public'),
  usePublicImpact: () => ({ data: undefined }),
}));
jest.mock('@/components/HashScrollHandler', () => ({ HashScrollHandler: () => null }));
// An async server component jsdom cannot render. renderPage supplies the
// messages instead; which namespaces each route sends is pinned by
// src/__tests__/i18n/marketing-messages.test.tsx.
jest.mock('@/components/i18n/ClientMessages', () => ({
  ClientMessages: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('next/navigation', () => ({
  ...jest.requireActual<object>('next/navigation'),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const params = (locale: Locale) => ({ params: Promise.resolve({ locale }) });

const renderPage = (locale: Locale, page: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {page}
    </NextIntlClientProvider>,
  );

/** The message's words with any tags removed, as a reader sees them. */
const plain = (text: string): string => text.replace(/<\/?\w+>/g, '');

describe.each(['en', 'fr', 'ar'] as const)('page marks (%s)', locale => {
  const m = MESSAGES[locale];

  beforeEach(() => {
    mockLocale = locale;
  });

  it('/ hangs the free-app note under the download button, outside it, on phones too', async () => {
    const { container } = renderPage(locale, await HomePage(params(locale)));
    const note = within(container).getByText(m.hero.downloadNote).closest('[data-mark="note"]');

    expect(note).not.toBeNull();
    expect(note?.querySelector('[data-mark="arrow"]')).not.toBeNull();
    // Shown at every width: in flow under the stacked buttons on phones,
    // pinned under the button from sm (owner decision 2026-10-18).
    // One class per assertion: toHaveClass with several names passes only
    // when all are present, so its negation would miss any single one.
    expect(note).not.toHaveClass('hidden');
    expect(note).not.toHaveClass('absolute');
    expect(note).toHaveClass('self-end', 'sm:absolute', 'sm:end-0', 'sm:top-full');
    // Its box is the download button's own wrapper, so it follows that button.
    const download = note?.previousElementSibling;
    expect(download).toHaveTextContent(m.hero.cta.download);
    expect(note?.closest('a, button')).toBeNull();
  });

  it('/ names each hero phone in the reader’s language, and fetches only the lead one first', async () => {
    const { container } = renderPage(locale, await HomePage(params(locale)));
    const phones = Array.from(container.querySelectorAll('#hero img'));
    const alts = m.hero.phoneAlt;

    expect(phones.map(img => img.getAttribute('alt'))).toEqual([
      alts.community,
      alts.onboarding,
      alts.home,
    ]);
    // The centre phone is the LCP image; the side ones must not compete with it.
    expect(phones.map(img => img.getAttribute('fetchpriority'))).toEqual([null, 'high', null]);
  });

  it('/ leaves direction and the Arabic face to the document, not the hero', async () => {
    const { container } = renderPage(locale, await HomePage(params(locale)));
    const hero = container.querySelector('#hero');

    // <html dir> comes from the locale layout; font-heading carries Noto Sans Arabic.
    expect(hero).not.toHaveAttribute('dir');
    expect(container.querySelector('#hero-heading')).toHaveClass('font-heading');
  });

  it('/ shows the "yes, all of it" note at every width: beside the label from sm, under it on phones', async () => {
    const { container } = renderPage(locale, await HomePage(params(locale)));
    const notes = within(container)
      .getAllByText(m.hero.trust.note)
      .map(el => el.closest('[data-mark="note"]'));

    expect(notes).toHaveLength(2);
    const [beside, phone] = notes;
    // From sm: pinned off the label's end, outside the flow.
    expect(beside).toHaveClass('hidden', 'sm:flex', 'absolute');
    expect(beside?.parentElement).toHaveTextContent(m.hero.trust.shareLabel);
    // Phones: in flow, on its own line, curling up onto the label above.
    expect(phone).not.toHaveClass('hidden');
    expect(phone).not.toHaveClass('absolute');
    expect(phone).toHaveClass('sm:hidden');
    expect(phone?.querySelector('[data-mark="arrow"]')).not.toBeNull();
    // Decoration only, both times: a screen reader hears the claim once.
    for (const note of notes) expect(note).toHaveAttribute('aria-hidden', 'true');
  });

  it('the 404 finishes its heading’s sentence with a note pointing at the app', async () => {
    const { container } = renderPage(locale, await MarketingNotFound());
    const copy = m.notFoundPage;

    expect(within(container).getByRole('heading', { level: 1 })).toHaveTextContent(copy.title);
    expect(container.querySelector('[data-mark="bag"]')).not.toBeNull();
    const note = within(container).getByText(copy.note).closest('[data-mark="note"]');
    expect(note).toHaveAttribute('aria-hidden', 'true');
    // Right above the two ways out: the app, then home.
    const actions = note?.nextElementSibling;
    expect(actions?.children[0]).toHaveTextContent(copy.ctaApp);
    expect(actions?.children[1]).toHaveTextContent(copy.ctaHome);
    expect(actions?.children[1]).toHaveAttribute('href', '/');
  });

  it('/consumer circles the saving on the first quick win, and only there', async () => {
    const { container } = renderPage(locale, await ConsumerPage(params(locale)));
    const stat = plain(m.consumer.quickWins.items[0]?.stat ?? '');
    const card = within(container).getByText(
      (_, el) => el?.tagName === 'P' && el.textContent === stat,
    );

    const circle = card.querySelector('[data-mark="circle"]');
    expect(circle).not.toBeNull();
    // The loop goes round the figure, not the words around it.
    expect(circle?.closest('.hd-word')?.textContent).toMatch(/90%/);
    // The two other stats carry none.
    const others = (m.consumer.quickWins.items.slice(1) ?? []).map(w => w.stat);
    others.forEach(other => {
      const p = within(container).getByText(other);
      expect(p.querySelector('[data-mark]')).toBeNull();
    });
  });

  it('/food-waste-facts underlines the 40%, and keeps the page’s one highlighter on the quote', async () => {
    const { container } = renderPage(locale, await FoodWasteFactsPage(params(locale)));
    const scale = container.querySelector('#scale');

    const underlines = scale?.querySelectorAll('[data-mark="underline"]') ?? [];
    expect(underlines).toHaveLength(1);
    expect(underlines[0]?.closest('.hd-word')?.textContent).toBe('40%');
    expect(container.querySelectorAll('[data-mark="highlight"]')).toHaveLength(1);
  });

  it('/marketplace-surprise-bag writes the commission note right above the closing sign-up', async () => {
    const { container } = renderPage(locale, await MarketplaceBagPage(params(locale)));
    const note = within(container)
      .getByText(m.marketplaceBag.closing.note)
      .closest('[data-mark="note"]');

    expect(note).not.toBeNull();
    expect(note).toHaveAttribute('aria-hidden', 'true');
    const next = note?.nextElementSibling;
    expect(next?.tagName).toBe('A');
    expect(next).toHaveAttribute('href', '/merchant-signup');
    expect(next).toHaveTextContent(m.marketplaceBag.closing.cta);
    // Decoration only: never inside the link it points at.
    expect(note?.closest('a')).toBeNull();
  });
});

it('the merchant note claims no free price, only no commission (owner, 2026-10-15)', () => {
  // A subscription is a real price, so the note may say nothing that reads as
  // "free" or "0 TND to start". It names commission, in every locale.
  expect(en.marketplaceBag.closing.note).toMatch(/commission/i);
  expect(fr.marketplaceBag.closing.note).toMatch(/commission/i);
  expect(ar.marketplaceBag.closing.note).toMatch(/عمولة/);
  [en, fr].forEach(m =>
    expect(m.marketplaceBag.closing.note).not.toMatch(/free|gratuit|pour commencer/i),
  );
});

it('an unknown locale path renders the 404 rather than a blank page', () => {
  expect(() => UnknownMarketingPath()).toThrow('NEXT_NOT_FOUND');
});

describe.each(['en', 'fr', 'ar'] as const)('second round of touches (%s)', locale => {
  const m = MESSAGES[locale];

  beforeEach(() => {
    mockLocale = locale;
  });

  it('/careers sticks "we are hiring" on the open roles heading, as decoration', () => {
    const { container } = renderPage(locale, <CareersPage />);
    const sticker = within(container).getByText(m.careers.positions.sticker);

    expect(sticker.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(sticker.closest('.hd-word')?.querySelector('[data-mark="circle"]')).not.toBeNull();
    // Hidden on phones, where it would land on the title.
    expect(sticker.closest('[aria-hidden="true"]')).toHaveClass('hidden', 'md:block');
  });

  it('/locations/[city] rings the first neighbourhood, and only that one', async () => {
    const { container } = renderPage(
      locale,
      await CityPage({ params: Promise.resolve({ locale, city: 'tunis' }) }),
    );
    const areas = container.querySelectorAll('#areas-heading ~ ul > li');

    expect(areas.length).toBeGreaterThan(1);
    expect(areas[0]?.querySelectorAll('[data-mark="circle"]')).toHaveLength(1);
    Array.from(areas)
      .slice(1)
      .forEach(li => expect(li.querySelector('[data-mark]')).toBeNull());
  });

  it('/esg underlines the 70% on the first hero figure', async () => {
    const { container } = renderPage(locale, await EsgPage(params(locale)));
    const underlined = Array.from(container.querySelectorAll('[data-mark="underline"]')).map(
      el => el.closest('.hd-word')?.textContent,
    );

    expect(underlined).toContain('70%');
  });

  it('/companies underlines the first figure, the CO2e saved per bag', () => {
    const { container } = renderPage(locale, <CompaniesPage />);
    const stats = container.querySelectorAll('.grid-cols-3 > div');

    expect(stats[0]?.querySelectorAll('[data-mark="underline"]')).toHaveLength(1);
    expect(stats[1]?.querySelector('[data-mark]')).toBeNull();
    expect(stats[2]?.querySelector('[data-mark]')).toBeNull();
  });

  it('/ sets its own canonical and language alternates now that the layout does not', async () => {
    const metadata = await generateHomeMetadata(params(locale));
    const alternates = metadata.alternates as
      { canonical?: string; languages?: Record<string, string> } | undefined;

    expect(alternates?.canonical).toMatch(new RegExp(`/${locale}$`));
    expect(Object.keys(alternates?.languages ?? {})).toEqual(
      expect.arrayContaining(['en', 'fr-TN', 'ar-TN', 'x-default']),
    );
  });
});

/**
 * Ink pieces (DESIGN.md §13.16) as each page places them. ink-pieces.test.tsx
 * covers the primitives and the message data; this covers the markup the page
 * wraps around them, which a primitive test cannot see.
 */
describe.each(['en', 'fr', 'ar'] as const)('ink pieces on the page (%s)', locale => {
  const m = MESSAGES[locale];

  beforeEach(() => {
    mockLocale = locale;
  });

  it('/how-to-collect strikes one price, and a screen reader hears it once, as a sentence', async () => {
    const { container } = renderPage(locale, await HowToCollectPage(params(locale)));
    const price = m.howToCollect.steps.find(step => 'price' in step && step.price)?.price;
    if (!price) throw new Error('no struck price in the messages');

    const strikes = container.querySelectorAll('[data-mark="strike"]');
    expect(strikes).toHaveLength(1);
    const block = strikes[0]?.closest('p');
    expect(within(block as HTMLElement).getByText(price.label)).toHaveClass('sr-only');
    // Every visible part of the pair is hidden, or the figures are read twice.
    const visible = Array.from(block?.children ?? []).filter(
      el => !el.classList.contains('sr-only'),
    );
    expect(visible.length).toBe(3);
    visible.forEach(el => expect(el).toHaveAttribute('aria-hidden', 'true'));
    expect(visible[0]).toHaveTextContent(price.was);
    expect(visible[1]).toHaveTextContent(price.now);
  });

  it('/how-to-collect ticks every bullet, and never draws on: the page has no scroll reveal', async () => {
    const { container } = renderPage(locale, await HowToCollectPage(params(locale)));
    const bullets = container.querySelectorAll('li');
    const ticks = container.querySelectorAll('[data-mark="tick"]');

    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks).toHaveLength(
      Array.from(bullets).filter(li => li.querySelector('[data-mark="tick"]')).length,
    );
    // A reveal or load trigger would leave the strokes undrawn forever here.
    [
      ...Array.from(ticks),
      ...Array.from(container.querySelectorAll('[data-mark="strike"]')),
    ].forEach(mark => expect(mark.getAttribute('class')).not.toMatch(/hd-play-(reveal|load)/));
  });

  it('/contact stamps the registered address, and draws one icon per card', async () => {
    const { container } = renderPage(locale, await ContactPage(params(locale)));
    const p = m.contact.provider;
    const postmarks = container.querySelectorAll('[data-mark="postmark"]');

    expect(postmarks).toHaveLength(1);
    expect(postmarks[0]).toHaveTextContent(p.city.toLocaleUpperCase(locale));
    expect(postmarks[0]).toHaveTextContent(p.zip);
    expect(postmarks[0]).toHaveTextContent(p.address);
    const icons = Array.from(container.querySelectorAll('[data-icon]')).map(el =>
      el.getAttribute('data-icon'),
    );
    expect(icons).toEqual(['pin', 'envelope', 'chat']);
  });

  it('/consumer draws its three quick wins and its three referral steps in ink', async () => {
    const { container } = renderPage(locale, await ConsumerPage(params(locale)));
    const icons = Array.from(container.querySelectorAll('[data-icon]')).map(el =>
      el.getAttribute('data-icon'),
    );

    expect(m.consumer.referral.steps).toHaveLength(3);
    expect(icons).toEqual(['wallet', 'globe', 'trophy', 'share', 'trophy', 'wallet']);
  });

  it('/locations rings the country in its hero, on load, and nothing else on the page', async () => {
    const { container } = renderPage(locale, await LocationsPage(params(locale)));
    const circles = container.querySelectorAll('[data-mark="circle"]');
    const word = { en: 'Tunisia', fr: 'Tunisie', ar: 'تونس' }[locale];

    expect(circles).toHaveLength(1);
    expect(circles[0]?.closest('h1')).not.toBeNull();
    expect(circles[0]?.parentElement).toHaveTextContent(word);
    expect(circles[0]?.getAttribute('class')).toMatch(/hd-play-load/);
  });

  it('/marketplace-surprise-bag draws its four benefits and the urgency strip in ink', async () => {
    const { container } = renderPage(locale, await MarketplaceBagPage(params(locale)));
    const icons = Array.from(container.querySelectorAll('[data-icon]')).map(el =>
      el.getAttribute('data-icon'),
    );

    expect(m.marketplaceBag.benefits.items).toHaveLength(4);
    expect(icons).toEqual(['moneybag', 'megaphone', 'people', 'chart', 'bolt']);
  });

  it('/partners draws its benefits, ticks every reason, and underlines only the first figure', async () => {
    const { container } = renderPage(locale, await PartnersPage(params(locale)));
    const icons = Array.from(container.querySelectorAll('[data-icon]')).map(el =>
      el.getAttribute('data-icon'),
    );
    expect(m.partners.benefits.items).toHaveLength(6);
    expect(icons).toEqual(['moneybag', 'megaphone', 'handshake', 'leaf', 'bin', 'news']);

    expect(container.querySelectorAll('[data-mark="tick"]')).toHaveLength(
      m.partners.whyUs.points.length,
    );

    const first = m.partners.whyNow.items[0]?.stat ?? '';
    const marked = Array.from(container.querySelectorAll('[data-mark="underline"]')).filter(
      el => el.parentElement?.textContent === first,
    );
    expect(marked).toHaveLength(1);
    // No scroll reveal on this page: a reveal trigger would never fire.
    expect(marked[0]?.getAttribute('class')).not.toMatch(/hd-play-(reveal|load)/);
  });

  it('/dream heads each winner with its drawing and rings "Tunisie" in the close', () => {
    mockLocale = locale;
    const { container } = renderPage(locale, <DreamClient />);
    const icons = Array.from(container.querySelectorAll('[data-icon]')).map(el =>
      el.getAttribute('data-icon'),
    );
    expect(icons).toEqual(['store', 'basket', 'globe', 'house']);

    const closing = Array.from(container.querySelectorAll('h2')).at(-1);
    const ring = closing?.querySelector('[data-mark="circle"]');
    expect(ring?.parentElement?.textContent).toBe(
      { en: 'Tunisia', fr: 'Tunisie', ar: 'تونس' }[locale],
    );
    expect(ring?.getAttribute('class')).not.toMatch(/hd-play-(reveal|load)/);
  });

  it('/locations pins every city card, right above its name', async () => {
    const { container } = renderPage(locale, await LocationsPage(params(locale)));
    const pins = container.querySelectorAll('[data-icon="pin"]');

    expect(pins.length).toBeGreaterThan(0);
    pins.forEach(pin => expect(pin.nextElementSibling?.tagName).toBe('H3'));
  });

  it('/blog tapes the featured photo, and nothing else', async () => {
    const { container } = renderPage(locale, await BlogPage(params(locale)));
    const prints = container.querySelectorAll('[data-mark="print"]');

    expect(prints).toHaveLength(1);
    expect(prints[0]?.querySelector('img')).not.toBeNull();
  });
});
