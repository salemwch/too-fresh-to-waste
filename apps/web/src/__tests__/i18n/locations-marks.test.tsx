/**
 * The city pages circle the city's name in their heading (DESIGN.md §13.14).
 * That copy lives in content/locations.ts, not in the messages, so there is no
 * tag for handdrawn-tags.test.ts to sweep: the name is found in the heading
 * at render time instead. `markWordIn` draws nothing unless the word occurs
 * exactly once, so a heading that drops or repeats its city name would lose
 * the mark silently. This is what makes that fail.
 */
import { render } from '@testing-library/react';

import { markWordIn, marks } from '@/components/handdrawn';
import { locales } from '@/i18n/config';
import { cities, t } from '@/content/locations';

const occurrences = (text: string, word: string): number => text.split(word).length - 1;

describe.each(cities.map(city => [city.slug, city] as const))('%s', (_slug, city) => {
  it.each(locales)('names the city exactly once in its %s heading', locale => {
    expect(occurrences(t(city.heading, locale), t(city.name, locale))).toBe(1);
  });

  it.each(locales)('renders the %s heading with the name circled and the words intact', locale => {
    const heading = t(city.heading, locale);
    const name = t(city.name, locale);
    const { container } = render(<h1>{markWordIn(heading, name, marks.circled('gold'))}</h1>);

    const circle = container.querySelector('[data-mark="circle"]');
    expect(circle).not.toBeNull();
    expect(circle?.parentElement?.textContent).toBe(name);
    // The reader and a crawler still get the heading as written.
    expect(container.textContent).toBe(heading);
  });
});

describe('markWordIn', () => {
  const mark = marks.underlined('green');

  it('leaves the text plain when the word is missing, rather than marking a guess', () => {
    const { container } = render(<p>{markWordIn('Fight Food Waste in Tunis', 'Sfax', mark)}</p>);

    expect(container.querySelector('[data-mark]')).toBeNull();
    expect(container.textContent).toBe('Fight Food Waste in Tunis');
  });

  it('leaves the text plain when the word repeats, since it cannot know which to mark', () => {
    const { container } = render(<p>{markWordIn('food for food', 'food', mark)}</p>);

    expect(container.querySelector('[data-mark]')).toBeNull();
    expect(container.textContent).toBe('food for food');
  });

  it('leaves the text plain for an empty word', () => {
    const { container } = render(<p>{markWordIn('Stop throwing away margin.', '', mark)}</p>);

    expect(container.querySelector('[data-mark]')).toBeNull();
  });

  it.each([
    ['inside a longer Latin word', 'Le meilleur de la Tunisie', 'Tunis'],
    ['joined to an Arabic prefix', 'كافح هدر الطعام بتونس', 'تونس'],
    ['followed by an Arabic diacritic', 'في تونسَ اليوم', 'تونس'],
  ])('refuses a match %s, rather than split the word', (_case, text, word) => {
    const { container } = render(<p>{markWordIn(text, word, mark)}</p>);

    expect(container.querySelector('[data-mark]')).toBeNull();
    expect(container.textContent).toBe(text);
  });

  it('counts only whole words, so a longer word does not make a match look repeated', () => {
    const { container } = render(
      <p>{markWordIn('Tunis, la capitale de la Tunisie', 'Tunis', mark)}</p>,
    );

    expect(container.querySelector('[data-mark]')?.parentElement?.textContent).toBe('Tunis');
  });

  it('treats an apostrophe as a word edge (de l’argent)', () => {
    const { container } = render(<p>{markWordIn('Gagnez de l’argent', 'argent', mark)}</p>);

    expect(container.querySelector('[data-mark]')?.parentElement?.textContent).toBe('argent');
  });

  it('marks the one occurrence and keeps the text around it', () => {
    const { container } = render(
      <p>{markWordIn('Stop throwing away margin.', 'margin.', mark)}</p>,
    );

    expect(container.querySelector('[data-mark="underline"]')?.parentElement?.textContent).toBe(
      'margin.',
    );
    expect(container.textContent).toBe('Stop throwing away margin.');
  });
});
