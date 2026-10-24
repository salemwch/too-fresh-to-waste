/**
 * offerTypeKey - the one place an offer type becomes a label.
 *
 * Every enum member must land on its own translated key, and anything else
 * must land on the neutral fallback, never on the raw value. The keys are
 * then resolved in all three bundles, so a type added to the enum without
 * its translation fails here instead of rendering "offers.types.x" in Arabic.
 */

import ar from '../../../../i18n/locales/ar.json';
import en from '../../../../i18n/locales/en.json';
import fr from '../../../../i18n/locales/fr.json';
import { OfferType } from '../../types/offer.types';
import { OFFER_TYPE_FALLBACK_KEY, offerTypeKey } from '../offerTypeLabel';

const ALL_TYPES = Object.values(OfferType);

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

describe('offerTypeKey', () => {
  it('covers a non-empty enum, so the table below cannot pass vacuously', () => {
    expect(ALL_TYPES.length).toBeGreaterThan(0);
  });

  it.each(ALL_TYPES)('maps %s to its own key', type => {
    expect(offerTypeKey(type)).toBe(`offers.types.${type}`);
  });

  it('gives every member a distinct key', () => {
    expect(new Set(ALL_TYPES.map(offerTypeKey)).size).toBe(ALL_TYPES.length);
  });

  it.each<[string, string | null | undefined]>([
    ['an unknown value', 'mystery_box'],
    ['the enum name instead of its value', 'SURPRISE_BAG'],
    ['an empty string', ''],
    ['a value with spaces', 'surprise bag'],
    ['a prototype property', 'constructor'],
    ['null', null],
    ['undefined', undefined],
  ])('falls back to the neutral key for %s', (_case, value) => {
    expect(offerTypeKey(value)).toBe(OFFER_TYPE_FALLBACK_KEY);
  });

  describe.each([
    ['en', en],
    ['fr', fr],
    ['ar', ar],
  ])('in %s', (_locale, bundle) => {
    it.each([...ALL_TYPES, 'unknown_type'])('%s resolves to a non-empty string', type => {
      const value = resolve(bundle, offerTypeKey(type));

      expect(typeof value).toBe('string');
      expect((value as string).trim()).not.toBe('');
    });
  });
});
