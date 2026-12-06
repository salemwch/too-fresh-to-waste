import { typedDir } from '../typed-dir';

/**
 * What the merchant typed takes its own direction once there is text; an empty
 * box keeps the window's, because `auto` over no text resolves to left-to-right.
 */
describe('typedDir', () => {
  it.each(['Panier du soir', 'سلة المساء', ' 12 '])('text %p takes its own direction', text => {
    expect(typedDir(text)).toBe('auto');
  });

  it.each(['', '   ', null, undefined])('nothing typed (%p) keeps the window direction', text => {
    expect(typedDir(text)).toBeUndefined();
  });
});
