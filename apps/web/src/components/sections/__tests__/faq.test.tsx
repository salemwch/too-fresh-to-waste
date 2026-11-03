/**
 * The homepage FAQ (Section 5) as a screen reader and a search engine meet it.
 *
 * A collapsed answer must be out of the accessibility tree: it used to be only
 * transparent and zero-height, so a screen reader read every answer under every
 * question. It must still be in the DOM, because the homepage FAQPage schema
 * describes these answers and they show on a click (.claude/rules/seo.md 6).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import fr from '../../../messages/fr.json';
import Section5 from '../Section5';

const MESSAGES = { en, fr, ar } as const;
const KEYS = ['faq1', 'faq2', 'faq3', 'faq4'] as const;

/** The answer regions a screen reader can reach (the section itself is a region too). */
const answerRegions = () =>
  screen.queryAllByRole('region').filter(region => region.id.startsWith('faq-answer-'));

describe.each(['en', 'fr', 'ar'] as const)('FAQ (%s)', locale => {
  const faqs = MESSAGES[locale].section5.faqs;

  const renderFaq = () =>
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <Section5 />
      </NextIntlClientProvider>,
    );

  it('keeps every collapsed answer out of the accessibility tree, but in the page', () => {
    const { container } = renderFaq();

    expect(answerRegions()).toHaveLength(0);
    KEYS.forEach((key, index) => {
      const panel = container.querySelector(`#faq-answer-${index + 1}`);
      expect(panel).not.toBeVisible();
      // Still rendered, words and all, for the schema and for find-in-page.
      expect(panel?.textContent?.length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: faqs[key].question })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });
  });

  it.each(KEYS.map((key, index) => [key, index] as const))(
    'opens %s into a named region a screen reader can reach, and closes it again',
    (key, index) => {
      const { container } = renderFaq();
      const trigger = screen.getByRole('button', { name: faqs[key].question });

      fireEvent.click(trigger);

      const region = screen.getByRole('region', { name: faqs[key].question });
      expect(region).toBeVisible();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(trigger).toHaveAttribute('aria-controls', region.id);
      // The other three stay closed.
      expect(answerRegions()).toHaveLength(1);

      fireEvent.click(trigger);

      expect(answerRegions()).toHaveLength(0);
      expect(container.querySelector(`#faq-answer-${index + 1}`)).not.toBeVisible();
    },
  );

  it('never caps an answer’s height or animates a layout property (§8.3 rule 1)', () => {
    const { container } = renderFaq();
    fireEvent.click(screen.getByRole('button', { name: faqs.faq4.question }));

    // faq4, the longest (an intro and a prize list), is the one a cap clipped.
    const panel = container.querySelector('#faq-answer-4') as HTMLElement;
    expect(panel.style.maxHeight).toBe('');
    expect(panel.style.transition).toBe('');
    const prizes = faqs.faq4.answer.split('\n').filter(line => line.trim());
    prizes.forEach(prize => expect(panel).toHaveTextContent(prize.trim()));
  });
});

/**
 * Find-in-page (Ctrl+F) reaches a closed answer: `hidden="until-found"` keeps
 * it out of view and out of the accessibility tree, but searchable, and the
 * browser fires `beforematch` on it before revealing a match, which opens the
 * question. jsdom does not search, so the test fires the event itself.
 */
describe.each(['en', 'ar'] as const)('FAQ find-in-page (%s)', locale => {
  const faqs = MESSAGES[locale].section5.faqs;
  const renderFaq = () =>
    render(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <Section5 />
      </NextIntlClientProvider>,
    );

  it('closes each answer as hidden="until-found", so the browser can still find its words', () => {
    const { container } = renderFaq();

    KEYS.forEach((_key, index) =>
      expect(container.querySelector(`#faq-answer-${index + 1}`)).toHaveAttribute(
        'hidden',
        'until-found',
      ),
    );
  });

  it.each(KEYS.map((key, index) => [key, index] as const))(
    'opens %s when the browser finds a match in it, and closes the one that was open',
    (key, index) => {
      const { container } = renderFaq();
      const other = KEYS[(index + 1) % KEYS.length]!;
      fireEvent.click(screen.getByRole('button', { name: faqs[other].question }));

      fireEvent(
        container.querySelector(`#faq-answer-${index + 1}`)!,
        new Event('beforematch', { bubbles: true }),
      );

      expect(screen.getByRole('button', { name: faqs[key].question })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(screen.getByRole('region', { name: faqs[key].question })).toBeVisible();
      expect(screen.getByRole('button', { name: faqs[other].question })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    },
  );

  it('closes a found answer again on a click, back to until-found', () => {
    const { container } = renderFaq();
    const panel = container.querySelector('#faq-answer-2')!;

    fireEvent(panel, new Event('beforematch', { bubbles: true }));
    fireEvent.click(screen.getByRole('button', { name: faqs.faq2.question }));

    expect(panel).toHaveAttribute('hidden', 'until-found');
  });

  it('puts no padding on the closed panel itself: until-found keeps its box, so padding would show as a gap', () => {
    const { container } = renderFaq();

    KEYS.forEach((_key, index) => {
      const panel = container.querySelector(`#faq-answer-${index + 1}`)!;
      expect(panel.className).not.toMatch(/(^|\s)(p|py|pb|pt)-/);
    });
  });
});
