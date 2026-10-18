import { RegexSecurityUtil } from '../../common/utils/regex-security.util';

/**
 * The text conditions the Search tab sends with a query: one condition per
 * word, each satisfied by the shop's name, town or street.
 */
describe('RegexSecurityUtil.buildWordsSearch — proximity search fields', () => {
  const FIELDS = ['name', 'address.city', 'address.street'];
  let regexUtil: RegexSecurityUtil;

  beforeEach(() => {
    regexUtil = new RegexSecurityUtil();
  });

  /** Whether a shop with these values satisfies every word condition. */
  const finds = (query: string, shop: Record<string, string>): boolean =>
    regexUtil.buildWordsSearch(query, FIELDS).every(word =>
      word.$or.some(condition => {
        const [path, { $regex, $options }] = Object.entries(condition)[0]!;
        return new RegExp($regex, $options).test(shop[path] ?? '');
      }),
    );

  it('builds one case-insensitive condition per word, over the three fields', () => {
    const words = regexUtil.buildWordsSearch('boulangerie msaken', FIELDS);

    expect(words).toHaveLength(2);
    for (const word of words) {
      expect(word.$or.map(c => Object.keys(c)[0])).toEqual(FIELDS);
      for (const condition of word.$or) {
        expect(Object.values(condition)[0]!.$options).toBe('i');
      }
    }
  });

  it.each([
    ['msaken', { name: 'Ennour', 'address.city': "M'saken" }],
    ['Msaken', { name: 'Ennour', 'address.city': 'M’saken' }],
    ['boulangerie msaken', { name: 'Boulangerie Ennour', 'address.city': 'Msaken' }],
    ['msaken boulangerie', { name: 'Boulangerie Ennour', 'address.city': 'Msaken' }],
    ['bourguiba', { name: 'Ennour', 'address.street': 'Avenue Habib-Bourguiba' }],
  ])('"%s" finds %j', (query, shop) => {
    expect(finds(query, shop)).toBe(true);
  });

  it.each([
    ['msaken', { name: 'Ennour', 'address.city': 'Sousse' }],
    ['boulangerie msaken', { name: 'Boulangerie Ennour', 'address.city': 'Sousse' }],
  ])('"%s" does not find %j', (query, shop) => {
    expect(finds(query, shop)).toBe(false);
  });

  it('returns no condition for an empty query', () => {
    expect(regexUtil.buildWordsSearch('', FIELDS)).toEqual([]);
    expect(regexUtil.buildWordsSearch('   ', FIELDS)).toEqual([]);
  });

  it('treats regex characters as separators, never as syntax', () => {
    // "+" splits words like a space (shared search rules), so it is ignored.
    expect(finds('Café+', { name: 'Café Sahloul' })).toBe(true);
    expect(finds('café+sahloul', { name: 'Café Sahloul' })).toBe(true);
    // Nothing but syntax: matched literally, never as a pattern.
    expect(finds('.*', { name: 'Café Sahloul' })).toBe(false);
  });
});
