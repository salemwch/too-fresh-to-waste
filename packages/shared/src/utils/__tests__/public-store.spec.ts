import { PUBLIC_SLUG_MAX_LENGTH, isPublicSlug } from '../public-store';

describe('isPublicSlug', () => {
  it.each(['chez-ali-tunis', 'a', 'cafe-2', 'x'.repeat(PUBLIC_SLUG_MAX_LENGTH)])(
    'accepts %j',
    value => {
      expect(isPublicSlug(value)).toBe(true);
    },
  );

  it.each([
    '',
    '.',
    '..',
    '-a',
    'a-',
    'a--b',
    'Chez-Ali',
    'chez ali',
    'a/b',
    '../x',
    'café',
    'x'.repeat(PUBLIC_SLUG_MAX_LENGTH + 1),
  ])('refuses %j', value => {
    expect(isPublicSlug(value)).toBe(false);
  });
});
