import { publicNameOf } from '../public-name.util';

describe('publicNameOf', () => {
  it.each([
    ['an email', 'yassine@mail.tn'],
    ['a phone number', '22 123 456'],
    ['a phone number in Arabic-Indic digits', '٢٢١٢٣٤٥٦'],
    ['a phone number in Eastern Arabic digits', '۲۲۱۲۳۴۵۶'],
    ['a name with a digit in it', 'Salma2'],
  ])('publishes nothing for %s', (_case, first) => {
    expect(publicNameOf(first, 'Ben Salah')).toBeNull();
  });

  it.each([
    ['Yassine', 'Ben Salah', 'Yassine B.'],
    ['Mohamed Amine', 'Trabelsi', 'Mohamed T.'],
    ['سلمى', 'بن علي', 'سلمى ب.'],
    ['Salma', '', 'Salma'],
  ])('publishes "%s" + "%s" as "%s"', (first, last, shown) => {
    expect(publicNameOf(first, last)).toBe(shown);
  });

  it.each([[''], ['   '], [null], [42]])(
    'publishes nothing for an empty or non-text field (%p)',
    first => {
      expect(publicNameOf(first, 'Ben Salah')).toBeNull();
    },
  );
});
