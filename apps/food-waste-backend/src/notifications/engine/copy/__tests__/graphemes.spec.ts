import { FSI, PDI, graphemesOf, truncateGraphemes, visibleLength } from '../graphemes';

describe('graphemes', () => {
  it.each([
    ['plain Latin', 'Chez Ali', 8],
    ['a combining accent is one grapheme', 'Café', 4],
    ['an emoji family is one grapheme', '\u{1F468}‍\u{1F469}‍\u{1F467}', 1],
    ['an emoji with a variation selector is one grapheme', '\u{1F37D}️', 1],
    ['Arabic letters', 'مخبزة', 5],
    ['directional isolates are not visible', `${FSI}مخبزة${PDI}`, 5],
    ['empty', '', 0],
  ])('%s', (_label, text, length) => {
    expect(visibleLength(text)).toBe(length);
  });

  it('splits by grapheme, never inside one', () => {
    expect(graphemesOf('é\u{1F37D}️')).toEqual(['é', '\u{1F37D}️']);
  });

  it('leaves text at exactly the limit unchanged', () => {
    expect(truncateGraphemes('abcde', 5)).toBe('abcde');
  });

  it('cuts one over the limit to the limit, the ellipsis included', () => {
    expect(truncateGraphemes('abcdef', 5)).toBe('abcd…');
    expect(visibleLength(truncateGraphemes('abcdef', 5))).toBe(5);
  });

  it('never splits an emoji family or a combining mark', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    expect(truncateGraphemes(`ab${family}cdéf`, 4)).toBe(`ab${family}…`);
    expect(truncateGraphemes(`abcéfg`, 5)).toBe('abcé…');
  });

  it('drops a space left before the ellipsis', () => {
    expect(truncateGraphemes('Chez Ali Baba', 6)).toBe('Chez…');
  });
});

describe('the bidi isolates (Unicode UAX #9)', () => {
  it('are first-strong isolate U+2068 and pop directional isolate U+2069', () => {
    expect(FSI).toBe('\u2068');
    expect(PDI).toBe('\u2069');
  });

  it('wrap a value without changing how long it looks', () => {
    expect(`${FSI}Ali${PDI}`).toHaveLength(5);
    expect(visibleLength(`${FSI}Ali${PDI}`)).toBe(3);
  });
});
