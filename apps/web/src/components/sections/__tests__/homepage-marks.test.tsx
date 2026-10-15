/**
 * The homepage sections that carry hand-drawn marks (DESIGN.md §13.14),
 * rendered for real in every locale.
 *
 * handdrawn-tags.test.ts proves the copy carries the right tags. This proves
 * the other half of the chain: the component handles those same tag names.
 * If a handler is renamed in one place only, `t.rich` drops the mark and
 * prints the message key instead, and nothing else fails.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { seoConfig } from '@/config/seo.config';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import AudienceSplit from '../AudienceSplit';
import Section2 from '../Section2';
import Section4 from '../Section4';
import Section5 from '../Section5';

import type { ComponentProps, ReactElement } from 'react';

jest.mock('@/i18n/routing', () => ({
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

/** Each section, the heading that carries its marks, and the marks in order. */
const SECTIONS = [
  ['AudienceSplit', <AudienceSplit key='a' />, 'audienceSplit.title', ['underline']],
  ['Section2', <Section2 key='2' />, 'section2.title', ['highlight', 'underline']],
  ['Section4', <Section4 key='4' />, 'section4.title', ['circle']],
] as const;

const renderIn = (locale: string, messages: Record<string, unknown>, ui: ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );

/**
 * The heading whose text starts with this message. Starts with, not equals:
 * Section 2's heading also holds a 🎁 whose aria-label joins its name.
 */
const headingFor = (messages: Record<string, unknown>, key: string): HTMLElement =>
  screen.getByRole('heading', { level: 2, name: name => name.startsWith(plain(messages, key)) });

/** The message as a reader sees it: tags removed, words kept. */
const plain = (messages: Record<string, unknown>, key: string): string =>
  String(key.split('.').reduce<unknown>((m, k) => (m as Record<string, unknown>)[k], messages))
    .replace(/<\/?\w+>/g, '')
    .trim();

describe.each(LOCALES)('homepage marks (%s)', (locale, messages) => {
  it.each(SECTIONS)('%s renders its heading with its marks, in order', (_name, ui, key, marks) => {
    renderIn(locale, messages, ui);
    const heading = headingFor(messages, key);

    const drawn = Array.from(heading.querySelectorAll('[data-mark]')).map(el =>
      el.getAttribute('data-mark'),
    );
    expect(drawn).toEqual(marks);
  });

  it('Section4 opens its header to the reveal the marks wait for', async () => {
    // The circle is `play="reveal"`: with motion allowed it stays unpainted
    // until an ancestor carries data-revealed. Section 4 has no
    // useScrollReveal, so its header is the only thing that can set it.
    renderIn(locale, messages, <Section4 />);
    const circle = headingFor(messages, 'section4.title').querySelector('[data-mark="circle"]');

    expect(circle).toHaveClass('hd-play-reveal');
    // Cream, not the gold of the word it circles, or the loop disappears into it.
    expect(circle).toHaveClass('text-brand-cream');
    expect(circle).not.toHaveClass('text-secondary');
    // introVisible is set from the section's animation-frame loop.
    await waitFor(() => expect(circle?.closest('[data-revealed="true"]')).not.toBeNull());
  });

  it('Section5 puts the note above the contact button, which writes to a real domain', () => {
    renderIn(locale, messages, <Section5 />);
    const copy = (messages as { section5: { ctaNote: string; ctaButton: string } }).section5;
    const button = screen.getByRole('link', { name: copy.ctaButton });
    const note = screen.getByText(copy.ctaNote).closest('[data-mark="note"]');

    expect(note).not.toBeNull();
    expect(note?.nextElementSibling).toBe(button);
    expect(within(button).queryByText(copy.ctaNote)).toBeNull();

    // The address used to sit on a domain that does not resolve
    // (toofreshtoowaste.com), so every message bounced. It must be the
    // site's own domain.
    const address =
      button
        .getAttribute('href')
        ?.replace(/^mailto:/, '')
        .split('?')[0] ?? '';
    const site = new URL(seoConfig.url).hostname.replace(/^www\./, '');
    expect(address).toBe(`support@${site}`);
  });
});
