/**
 * /mission-driven's tension cards: two buttons choose which side of a tension
 * the card describes. Each says whether it is the chosen one (`aria-pressed`),
 * shows a focus ring, and the sliding fill follows the chosen side in Arabic.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../../../messages/ar.json';
import en from '../../../../../messages/en.json';
import MissionDrivenPage from '../page';

import type { ComponentProps } from 'react';

jest.mock('@/components/layout', () => ({ Header: () => null }));
jest.mock('@/i18n/routing', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const MESSAGES = { en, ar } as const;

const renderPage = (locale: keyof typeof MESSAGES = 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <MissionDrivenPage />
    </NextIntlClientProvider>,
  );

const tension = en.missionDriven.tensions.items[0]!;
/** The first card, found from its two buttons. */
const firstCard = () =>
  screen.getByRole('button', { name: tension.left }).closest('div.rounded-3xl') as HTMLElement;

it('says which side is chosen, and moves the choice on click', () => {
  renderPage();
  const card = within(firstCard());
  const left = card.getByRole('button', { name: tension.left });
  const right = card.getByRole('button', { name: tension.right });

  // Every tension starts leaning right: the page's argument.
  expect(right).toHaveAttribute('aria-pressed', 'true');
  expect(left).toHaveAttribute('aria-pressed', 'false');
  expect(card.getByText(tension.rightDesc)).toBeInTheDocument();

  fireEvent.click(left);

  expect(left).toHaveAttribute('aria-pressed', 'true');
  expect(right).toHaveAttribute('aria-pressed', 'false');
  expect(card.getByText(tension.leftDesc)).toBeInTheDocument();
});

it('shows the focus ring on both buttons, inside the card so its rounded edge does not clip it', () => {
  renderPage();
  const card = within(firstCard());

  for (const name of [tension.left, tension.right]) {
    const button = card.getByRole('button', { name });
    expect(button).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-inset');
    expect(button).toHaveAttribute('type', 'button');
  }
});

it('slides the fill toward the chosen side in either direction', () => {
  renderPage();
  const indicator = firstCard().querySelector('[data-tension-indicator]');

  // Right chosen: one width toward the inline end, mirrored under rtl.
  expect(indicator).toHaveClass('start-0', 'translate-x-full', 'rtl:-translate-x-full');

  fireEvent.click(within(firstCard()).getByRole('button', { name: tension.left }));

  expect(indicator).toHaveClass('translate-x-0');
  expect(indicator).not.toHaveClass('translate-x-full');
});

it('keeps unchosen labels readable: 75% teal on white, 5.12:1 (§11.1)', () => {
  renderPage();
  const left = within(firstCard()).getByRole('button', { name: tension.left });

  expect(left).toHaveClass('text-primary-500/75');
  expect(left.className).not.toMatch(/text-primary-500\/40/);
});

it('sets the pull quote rule on the inline start edge, so it mirrors in Arabic', () => {
  const { container } = renderPage('ar');
  const quote = within(container).getByText(ar.missionDriven.origin.quote, { exact: false });

  expect(quote.parentElement).toHaveClass('border-s-4');
  expect(quote.parentElement).not.toHaveClass('border-l-4');
});

it('says the lean line in the reader’s language, never in English on the Arabic page', () => {
  const { container } = renderPage('ar');

  expect(container).not.toHaveTextContent('- but we hold the tension');
  // One per tension card.
  expect(within(container).getAllByText(ar.missionDriven.tensions.holdTension)).toHaveLength(
    ar.missionDriven.tensions.items.length,
  );
});

describe('closing doors', () => {
  const door = en.missionDriven.invitation.doors[0]!;
  const doorLink = () => screen.getByRole('link', { name: new RegExp(door.label) });

  it('points its arrow the way Arabic reads, and moves it that way on hover', () => {
    renderPage('ar');
    const arrow = screen
      .getByRole('link', { name: new RegExp(ar.missionDriven.invitation.doors[0]!.label) })
      .querySelector('svg');

    expect(arrow).toHaveClass('rtl:rotate-180');
    expect(arrow?.getAttribute('class')).toMatch(/rtl:group-hover:-translate-x-sm/);
  });

  it('moves nothing under reduced motion: the arrow only slides when motion is allowed', () => {
    renderPage();
    const arrow = doorLink().querySelector('svg')!;
    const classes = arrow.getAttribute('class')!.split(/\s+/);

    // Every translate is behind motion-safe; the colour change stays for everyone.
    classes
      .filter(name => name.includes('translate'))
      .forEach(name => expect(name).toMatch(/^motion-safe:/));
  });

  it('shows the tagline on keyboard focus and on touch, not on mouse hover alone', () => {
    renderPage();
    const tagline = within(doorLink()).getByText(door.tagline);

    expect(tagline).toHaveClass('group-hover:opacity-100', 'group-focus-visible:opacity-100');
    // Phones have no hover: there the tagline is always shown.
    expect(tagline).toHaveClass('[@media(hover:none)]:opacity-100');
  });

  it('changes colour, not size, on hover: no padding or height moves under the pointer', () => {
    renderPage();
    const link = doorLink();
    const before = link.innerHTML;

    fireEvent.mouseEnter(link);

    // Hover is CSS (group-hover), so the markup does not change...
    expect(link.innerHTML).toBe(before);
    // ...and no hover rule touches a layout property.
    const hoverRules = Array.from(link.querySelectorAll('*'))
      .flatMap(el => (el.getAttribute('class') ?? '').split(/\s+/))
      .filter(name => /group-hover:|group-focus-visible:/.test(name));
    hoverRules.forEach(name => expect(name).not.toMatch(/:(p[xytbse]?|m[xytbse]?|h|max-h|min-h)-/));
  });
});
