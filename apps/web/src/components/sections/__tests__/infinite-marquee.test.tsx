/**
 * The homepage features strip (InfiniteMarquee). It was a horizontal scroller
 * centred with `justify-center` and its scrollbar hidden: on a phone the items
 * overflowing on the start side could never be scrolled to, and a keyboard
 * could not reach the scroller at all. It wraps instead, so every item is on
 * screen at every width. Jest cannot measure layout, so this holds the classes
 * that carry it and the content that must all be there.
 */
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import InfiniteMarquee from '../InfiniteMarquee';

const MESSAGES = { en, fr, ar } as const;

describe.each(['en', 'fr', 'ar'] as const)('features strip (%s)', locale => {
  const renderStrip = () =>
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <InfiniteMarquee />
      </NextIntlClientProvider>,
    );

  it('shows every feature once, in a row that wraps rather than scrolls', () => {
    const { container, getByText } = renderStrip();
    const labels = Object.values(MESSAGES[locale].marquee);

    expect(labels.length).toBeGreaterThanOrEqual(9);
    labels.forEach(label => expect(getByText(label)).toBeInTheDocument());

    const row = getByText(labels[0]!).closest('ul');
    expect(row).toHaveClass('flex-wrap', 'justify-center');
    expect(row?.children).toHaveLength(labels.length);
    // Nothing scrolls sideways, so nothing can be stranded off screen.
    expect(container.querySelector('[class*="overflow-x-auto"]')).toBeNull();
  });

  it('keeps the icons out of the accessibility tree: the words carry the meaning', () => {
    const { container } = renderStrip();

    container.querySelectorAll('svg').forEach(icon => {
      expect(icon).toHaveAttribute('aria-hidden', 'true');
    });
  });
});
