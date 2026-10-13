import { parseTokenLifetimeSeconds } from '../token-lifetimes';

/*
 * TokenService signs every token with this parser and the ended-session list
 * sizes its entries with it, so the two can only agree if both read the same
 * function. Anything it refuses is signed with UNPARSEABLE_LIFETIME_SECONDS.
 */
describe('parseTokenLifetimeSeconds', () => {
  it.each([
    ['30s', 30],
    ['15m', 900],
    ['1h', 3_600],
    ['30d', 2_592_000],
    ['365d', 31_536_000],
    ['0s', 0],
  ])('reads %p as %i seconds', (value, seconds) => {
    expect(parseTokenLifetimeSeconds(value)).toBe(seconds);
  });

  it.each([
    ['a bare number', '900'],
    ['a word unit', '15 minutes'],
    ['an upper-case unit', '15M'],
    ['a fraction', '1.5h'],
    ['surrounding space', ' 15m'],
    ['a week unit', '2w'],
    ['a negative amount', '-15m'],
    ['nothing', ''],
  ])('refuses %s (%p)', (_case, value) => {
    expect(parseTokenLifetimeSeconds(value)).toBeNull();
  });
});
