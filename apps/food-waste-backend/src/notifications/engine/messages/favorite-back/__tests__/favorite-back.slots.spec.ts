import { COPY_TEXT_MAX } from '@foodwaste/shared';

import { checkTemplate } from '../../../copy/copy-guard';
import { FAVORITE_BACK_DEFAULT_COPY } from '../favorite-back.copy';
import {
  COPY_SLOTS,
  type CopySlot,
  mergeCopy,
  overrideText,
  parseCopyOverride,
  slotPath,
  SLOT_RULES,
  slotText,
} from '../favorite-back.slots';

describe('favourite-back slots', () => {
  it('reads and overrides every slot by one name', () => {
    const merged = mergeCopy(FAVORITE_BACK_DEFAULT_COPY, {
      fr: {
        body: 'Chez {shop} : {price}. {pickup}.',
        phrases: { stockPlenty: '{left} paniers à sauver' },
      },
    });

    expect(slotText(merged.fr, 'body')).toBe('Chez {shop} : {price}. {pickup}.');
    // Not the default ('{left} paniers'), so a merge that did nothing fails here.
    expect(slotText(merged.fr, 'stockPlenty')).toBe('{left} paniers à sauver');
    expect(slotText(merged.fr, 'title')).toBe(slotText(FAVORITE_BACK_DEFAULT_COPY.fr, 'title'));
    expect(merged.en).toEqual(FAVORITE_BACK_DEFAULT_COPY.en);
  });

  it('a slot left out of the override is the code default ("reset to default")', () => {
    expect(mergeCopy(FAVORITE_BACK_DEFAULT_COPY, {})).toEqual(FAVORITE_BACK_DEFAULT_COPY);
    expect(overrideText({}, 'ar', 'title')).toBeUndefined();
  });

  it.each(COPY_SLOTS)('%s has a JSON path', slot => {
    expect(slotPath('fr', slot)).toMatch(/^fr\.(title|body|phrases\.[a-zA-Z]+)$/);
  });

  it('keeps only known locales, parts and phrases, and says where it refused', () => {
    const { override, errors } = parseCopyOverride({
      en: {
        title: 'Back {emoji}',
        subtitle: 'x',
        variants: { A: { title: 'x' } },
        phrases: { priceOnly: '{newPrice}', priceFree: 'x' },
        extra: 1,
      },
      de: { variants: {} },
      fr: 'not an object',
      ar: { phrases: { stockScarce: 7, stockPlenty: 'y'.repeat(COPY_TEXT_MAX + 1) } },
      __proto__: { polluted: true },
    });

    expect(override).toEqual({
      en: { title: 'Back {emoji}', phrases: { priceOnly: '{newPrice}' } },
      ar: { phrases: {} },
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: 'copy.en.subtitle', code: 'VALIDATION_NOT_ALLOWED' },
        // One wording in 1B: a variants section is refused until the A/B PR adds it.
        { field: 'copy.en.variants', code: 'VALIDATION_NOT_ALLOWED' },
        { field: 'copy.en.phrases.priceFree', code: 'VALIDATION_NOT_ALLOWED' },
        { field: 'copy.en.extra', code: 'VALIDATION_NOT_ALLOWED' },
        { field: 'copy.de', code: 'VALIDATION_NOT_ALLOWED' },
        { field: 'copy.fr', code: 'VALIDATION_INVALID' },
        { field: 'copy.ar.phrases.stockScarce', code: 'VALIDATION_TEXT' },
        {
          field: 'copy.ar.phrases.stockPlenty',
          code: 'VALIDATION_MAX_LENGTH',
          params: { max: COPY_TEXT_MAX },
        },
      ]),
    );
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it.each([null, 'x', 3, []])('refuses an override that is %p', value => {
    expect(parseCopyOverride(value)).toEqual({
      override: {},
      errors: [{ field: 'copy', code: 'VALIDATION_INVALID' }],
    });
  });
});

describe('SLOT_RULES: what each slot may and must hold', () => {
  const FRAME = ['shop', 'price', 'stock', 'pickup', 'emoji'];
  const table: [CopySlot, string[], string[], boolean][] = [
    ['title', FRAME, [], false],
    ['body', FRAME, ['shop', 'price', 'pickup'], false],
    ['priceDiscount', ['newPrice', 'oldPrice'], ['newPrice', 'oldPrice'], false],
    ['priceOnly', ['newPrice'], ['newPrice'], false],
    ['stockScarce', ['left'], ['left'], true],
    ['stockPlenty', ['left'], ['left'], false],
    ['pickupToday', ['until'], ['until'], false],
    ['pickupTomorrow', ['from', 'until'], ['until'], false],
    ['pickupDate', ['date', 'until'], ['date', 'until'], false],
  ];

  it('has a rule for every slot, and no other', () => {
    expect(table.map(([slot]) => slot).sort()).toEqual([...COPY_SLOTS].sort());
  });

  it.each(table)('%s', (slot, allowed, required, urgency) => {
    const rule = SLOT_RULES[slot];
    expect(rule.urgency).toBe(urgency);
    // Every allowed token is accepted; none other is.
    expect(checkTemplate(allowed.map(t => `{${t}}`).join(' '), rule)).toEqual([]);
    expect(checkTemplate('{zzz}', { ...rule, required: [] })).toEqual([
      { rule: 'token_not_allowed', token: '{zzz}' },
    ]);
    // Plain words hold none of the required tokens: each is asked for, in order.
    expect(checkTemplate('plain words', rule)).toEqual(
      required.map(token => ({ rule: 'token_required', token: `{${token}}` })),
    );
  });
});

describe('parseCopyOverride: limits and shapes', () => {
  it('accepts a text of exactly COPY_TEXT_MAX and refuses one more', () => {
    const at = (length: number) => parseCopyOverride({ en: { title: 'a'.repeat(length) } });

    expect(at(COPY_TEXT_MAX).errors).toEqual([]);
    expect(at(COPY_TEXT_MAX).override).toEqual({ en: { title: 'a'.repeat(COPY_TEXT_MAX) } });
    expect(at(COPY_TEXT_MAX + 1).errors).toEqual([
      { field: 'copy.en.title', code: 'VALIDATION_MAX_LENGTH', params: { max: COPY_TEXT_MAX } },
    ]);
  });

  it.each([null, 'x', 3, ['a'], true])('refuses phrases that are %p, naming the field', value => {
    expect(parseCopyOverride({ en: { phrases: value } })).toEqual({
      override: { en: {} },
      errors: [{ field: 'copy.en.phrases', code: 'VALIDATION_INVALID' }],
    });
  });
});
