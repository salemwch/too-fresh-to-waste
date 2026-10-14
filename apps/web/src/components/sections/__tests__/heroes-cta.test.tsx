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
    expect(link).toHaveAttribute('href', '/partners');
    // The annotation repeats the link for pointer users only.
    expect(screen.getAllByRole('link')).toEqual([link]);
    expect(screen.getByText(copy['subtitle'] ?? '')).toBeInTheDocument();
  });

  it('keeps the handwritten note out of the tab order and the accessibility tree', () => {
    const { container } = renderIn(locale, messages);

    const notes = container.querySelectorAll('a[aria-hidden="true"]');
    expect(notes.length).toBeGreaterThan(0);
    notes.forEach(note => {
      expect(note).toHaveAttribute('tabindex', '-1');
      expect(note).toHaveAttribute('href', '/partners');
      expect(note).toHaveTextContent(copy['annotation'] ?? '');
    });
  });
});

it('no locale still carries the removed newsletter namespace', () => {
  for (const [, messages] of LOCALES) {
    expect(messages).not.toHaveProperty('newsletter');
  }
});
