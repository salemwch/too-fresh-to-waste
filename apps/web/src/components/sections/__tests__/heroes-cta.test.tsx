/**
 * The "Join local heroes" section that replaced the Brevo newsletter signup.
 *
 * Driven from the real locale files, so a missing key or a dropped
 * <heroes> tag in any of en / fr / ar fails here rather than rendering a raw
 * key on the live site.
 */
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import HeroesCta from '../HeroesCta';

import type { ComponentProps } from 'react';

/** A store listing: Google Play today, the App Store once iOS is published. */
const STORE_LISTING =
  /^https:\/\/(play\.google\.com\/store\/apps\/details\?id=|apps\.apple\.com\/)/;

const mockPathname = jest.fn(() => '/');

jest.mock('@/i18n/routing', () => ({
  usePathname: () => mockPathname(),
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const LOCALES = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const;

const renderIn = (locale: string, messages: Record<string, unknown>) =>
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <HeroesCta />
    </NextIntlClientProvider>,
  );

describe.each(LOCALES)('HeroesCta (%s)', (locale, messages) => {
  const copy = (messages as { heroesCta: Record<string, string> }).heroesCta;
  const heroesWord = /<heroes>(.+)<\/heroes>/.exec(copy['heading'] ?? '')?.[1];

  it('has every key, and the heading marks exactly one word as the link', () => {
    expect(copy['heading']).toBeTruthy();
    expect(copy['subtitle']).toBeTruthy();
    expect(copy['annotation']).toBeTruthy();
    expect(heroesWord).toBeTruthy();
  });

  it('renders the heading with the marked word as the one focusable link', () => {
    renderIn(locale, messages);

    const heading = screen.getByRole('heading', { level: 2 });
    const link = within(heading).getByRole('link');

    expect(link).toHaveTextContent(heroesWord ?? '');
    expect(link).toHaveAttribute('href', '/heroes');
    // The handwritten note is not a link: besides the word, the only links are
    // the store buttons. Google Play always has its URL, so there is at least one;
    // App Store is a link too once it has one, and a modal button until then.
    const others = screen.getAllByRole('link').filter(a => a !== link);
    expect(others.length).toBeGreaterThan(0);
    others.forEach(a => expect(a.getAttribute('href')).toMatch(STORE_LISTING));
    expect(screen.getByText(copy['subtitle'] ?? '')).toBeInTheDocument();
  });

  it('shows the handwritten note as plain text, outside the accessibility tree', () => {
    const { container } = renderIn(locale, messages);

    // Every rendered copy of the note (phone and wider layouts) is decorative
    // text, and none of them sits inside a link.
    const notes = Array.from(container.querySelectorAll('[aria-hidden="true"]')).filter(
      el => el.textContent === copy['annotation'],
    );
    expect(notes.length).toBeGreaterThan(0);
    notes.forEach(note => {
      expect(note.closest('a')).toBeNull();
    });
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.filter(a => a.getAttribute('href') === '/heroes')).toHaveLength(1);
    const storeLinks = links.filter(a => a.getAttribute('href') !== '/heroes');
    expect(storeLinks.length).toBeGreaterThan(0);
    storeLinks.forEach(a => expect(a.getAttribute('href')).toMatch(STORE_LISTING));
  });

  it('draws the brush under the linked word, inside the link, dimming with its hover', () => {
    renderIn(locale, messages);
    const link = within(screen.getByRole('heading', { level: 2 })).getByRole('link');
    const underline = link.querySelector('[data-mark="underline"]');

    expect(underline).not.toBeNull();
    expect(underline).toHaveClass('group-hover/heroes:opacity-70');
    expect(underline).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders the note twice: stacked for phones, pinned above the word from sm', () => {
    const { container } = renderIn(locale, messages);
    const arrows = Array.from(container.querySelectorAll('[data-mark="note"] [data-mark="arrow"]'));

    expect(container.querySelectorAll('[data-mark="note"]')).toHaveLength(2);
    // A short arrow straight down for phones, a curve onto the word from sm.
    expect(arrows.map(svg => svg.getAttribute('viewBox'))).toEqual(['0 0 40 48', '0 0 84 60']);
  });

  it('ends on the two store buttons, right after the subtitle that invites the reader', () => {
    const { container } = renderIn(locale, messages);
    const store = (
      messages as { section2: { downloadButtons: Record<string, Record<string, string>> } }
    ).section2.downloadButtons;
    const subtitle = screen.getByText(copy['subtitle'] ?? '');
    const buttons = subtitle.nextElementSibling;

    expect(buttons?.children).toHaveLength(2);
    expect(buttons?.children[0]).toHaveAccessibleName(
      `${store['appStore']?.['prefix']} ${store['appStore']?.['name']}`,
    );
    expect(buttons?.children[1]).toHaveAccessibleName(
      `${store['playStore']?.['prefix']} ${store['playStore']?.['name']}`,
    );
    expect(buttons?.parentElement).toBe(container.querySelector('section'));
  });
});

it('is not drawn on the Heroes Wall itself, where it would link to the page it is on', () => {
  mockPathname.mockReturnValueOnce('/heroes');
  const { container } = renderIn('en', en);
  expect(container).toBeEmptyDOMElement();
});

it('is drawn on every other marketing page, the nested ones included', () => {
  for (const path of ['/', '/partners', '/heroes-and-more', '/locations/tunis']) {
    mockPathname.mockReturnValueOnce(path);
    const { container, unmount } = renderIn('en', en);
    expect(container.querySelector('#heroes-cta-heading')).not.toBeNull();
    unmount();
  }
});

it('no locale still carries the removed newsletter namespace', () => {
  for (const [, messages] of LOCALES) {
    expect(messages).not.toHaveProperty('newsletter');
  }
});
