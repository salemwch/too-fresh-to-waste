/**
 * The counter on /companies counts each stat up from zero. It read only
 * digits and dots, so French "5,25 kg" counted to "525, kg". These pin the
 * parse against the values the page really shows, in every locale.
 */
import ar from '../../messages/ar.json';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';
import { formatFigure, parseFigure } from '../count-up';

describe('parseFigure', () => {
  it.each([
    ['5,25 kg', 5.25, ',', '', ' kg'],
    ['5.25 kg', 5.25, '.', '', ' kg'],
    ['5.25 كغ', 5.25, '.', '', ' كغ'],
    ['8%', 8, '.', '', '%'],
    ['~70 %', 70, '.', '~', ' %'],
  ])('reads %p as %p, keeping its mark and words', (text, value, mark, before, after) => {
    expect(parseFigure(text)).toMatchObject({ value, mark, before, after });
  });

  it('gives nothing to count for a value without a number', () => {
    expect(parseFigure('∞')).toBeNull();
    expect(parseFigure('')).toBeNull();
  });
});

describe('formatFigure', () => {
  it('writes a halfway value the way the original is written', () => {
    const figure = parseFigure('5,25 kg');
    expect(figure && formatFigure(figure, 2.5)).toBe('2,50 kg');
  });

  it('starts from zero in the same shape', () => {
    const figure = parseFigure('70%');
    expect(figure && formatFigure(figure, 0)).toBe('0%');
  });
});

describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('the /companies stats in %s', (_locale, messages) => {
  it.each(messages.companies.hero.stats.map(stat => [stat.value]))(
    '%s counts up to exactly itself',
    value => {
      const figure = parseFigure(value);
      expect(figure).not.toBeNull();
      expect(figure && formatFigure(figure, figure.value)).toBe(value);
    },
  );
});
