/**
 * getBadgeTitleKey - the badge type the leaderboard API sends, to the i18n key
 * of that badge's name.
 *
 * The leaderboard rows translate a known type and fall back to the server's own
 * (English) name for anything else. So two properties carry the feature:
 *
 *   - every type the app knows resolves to a key that exists in en, fr and ar,
 *     or the row renders a raw key path instead of a name;
 *   - anything else, including a wire value that names a member every object
 *     has ('constructor', '__proto__'), resolves to null, which is what sends
 *     the row to the server's name instead of to `t(undefined)`.
 */
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { ALL_BADGE_TYPES, BADGE_METADATA, getBadgeTitleKey } from '../badges';
import { BadgeType } from '../../types/loyalty.types';

/** Walks a dotted i18n key through a locale file; undefined when any segment is missing. */
const lookup = (dict: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node != null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      dict,
    );

const LOCALES: ReadonlyArray<[string, unknown]> = [
  ['en', en],
  ['fr', fr],
  ['ar', ar],
];

describe('getBadgeTitleKey', () => {
  it('knows every badge type the app ships', () => {
    // Guards the table below: if the enum grows, the new type is in it.
    expect(ALL_BADGE_TYPES).toEqual(Object.values(BadgeType));
  });

  it.each(ALL_BADGE_TYPES)('resolves %s to that badge title key', type => {
    expect(getBadgeTitleKey(type)).toBe(BADGE_METADATA[type].titleKey);
  });

  describe.each(LOCALES)('in %s', (_locale, dict) => {
    it.each(ALL_BADGE_TYPES)('the key for %s names the badge (not a missing key)', type => {
      const key = getBadgeTitleKey(type);

      expect(key).not.toBeNull();
      const title = lookup(dict, key ?? '');
      expect(typeof title).toBe('string');
      expect(title).not.toBe('');
    });
  });

  // The fallback is the caller's job; this only has to say "not mine".
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['a type added server-side first', 'zero_waste_hero'],
    ['the enum member name instead of its value', 'ECO_WARRIOR'],
    ["the server's display name", 'Eco Warrior'],
    ['a different case', 'Eco_Warrior'],
    ['__proto__', '__proto__'],
    ['constructor', 'constructor'],
    ['toString', 'toString'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['valueOf', 'valueOf'],
  ])('returns null for %s', (_label, type) => {
    expect(getBadgeTitleKey(type)).toBeNull();
  });
});
