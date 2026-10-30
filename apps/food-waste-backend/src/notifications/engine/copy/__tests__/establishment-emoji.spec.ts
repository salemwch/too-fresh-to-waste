import { EstablishmentType } from '@foodwaste/shared';

import { graphemesOf } from '../graphemes';
import { establishmentEmojiOf, ESTABLISHMENT_EMOJI } from '../establishment-emoji';

describe('establishment emoji', () => {
  it.each(Object.values(EstablishmentType))('%s has one pictograph', type => {
    const emoji = establishmentEmojiOf(type);
    expect(graphemesOf(emoji)).toHaveLength(1);
    expect(emoji).toMatch(/\p{Extended_Pictographic}/u);
  });

  it('names every type, so a new type fails here first', () => {
    expect(Object.keys(ESTABLISHMENT_EMOJI).sort()).toEqual(
      Object.values(EstablishmentType).sort(),
    );
  });

  it.each([undefined, null, '', 'spaceship', 'toString', 42])(
    'falls back to the shopping bag for %p',
    type => {
      expect(establishmentEmojiOf(type)).toBe(ESTABLISHMENT_EMOJI[EstablishmentType.OTHER]);
    },
  );
});
