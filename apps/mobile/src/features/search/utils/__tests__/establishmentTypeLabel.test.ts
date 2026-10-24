/**
 * establishmentTypeLabelKey - the map sheet's type badge.
 *
 * Every `EstablishmentType` must name the category the home rail files it
 * under, and every key must resolve in en, fr and ar, so the badge never shows
 * a raw enum value ("pastry_shop") or a missing-key path.
 */

import ar from '../../../../i18n/locales/ar.json';
import en from '../../../../i18n/locales/en.json';
import fr from '../../../../i18n/locales/fr.json';
import { CATEGORY_BY_TYPE } from '@/features/offers/constants/establishmentCategories';
import { EstablishmentType } from '@/features/offers/types/offer.types';

import { establishmentTypeLabelKey } from '../establishmentTypeLabel';

const ALL_TYPES = Object.values(EstablishmentType);

const resolve = (bundle: object, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node != null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      bundle,
    );

describe('establishmentTypeLabelKey', () => {
  it('covers a non-empty enum, so the table below cannot pass vacuously', () => {
    expect(ALL_TYPES.length).toBeGreaterThan(0);
  });

  it.each(ALL_TYPES)('names %s by the category the rail files it under', type => {
    expect(establishmentTypeLabelKey(type)).toBe(
      `establishmentCategories.${CATEGORY_BY_TYPE[type]}`,
    );
  });

  it('keeps the specific label where a category has one (bakery is not "Other")', () => {
    expect(establishmentTypeLabelKey(EstablishmentType.BAKERY)).toBe(
      'establishmentCategories.bakery',
    );
    expect(establishmentTypeLabelKey(EstablishmentType.PASTRY_SHOP)).toBe(
      'establishmentCategories.pastry',
    );
  });

  it.each([
    ['an unknown value', 'space_station'],
    ['the enum name instead of its value', 'BAKERY'],
    ['an empty string', ''],
    ['a prototype property', 'constructor'],
  ])('falls back to "Other" for %s', (_case, value) => {
    expect(establishmentTypeLabelKey(value)).toBe('establishmentCategories.other');
  });

  describe.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ])('in %s', (_locale, bundle) => {
    it.each([...ALL_TYPES, 'unknown_type'])('%s resolves to a non-empty string', type => {
      const value = resolve(bundle, establishmentTypeLabelKey(type));

      expect(typeof value).toBe('string');
      expect((value as string).trim()).not.toBe('');
    });
  });
});
