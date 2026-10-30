import { formatOfferPrice } from '@foodwaste/shared';

import { APP_LOCALES } from '../../../../../common/i18n/request-locale';
import { checkTemplate } from '../../../copy/copy-guard';
import { graphemesOf, visibleLength } from '../../../copy/graphemes';
import { FAVORITE_BACK_DEFAULT_COPY } from '../favorite-back.copy';
import { FIXTURE_SHOP_NAMES, worstCaseCases } from '../favorite-back.fixtures';
import { renderFavoriteBack } from '../favorite-back.render';
import { COPY_SLOTS, SLOT_RULES, slotText } from '../favorite-back.slots';
import { validateFavoriteBackCopy } from '../favorite-back.validation';

describe('the worst cases', () => {
  it.each(Object.entries(FIXTURE_SHOP_NAMES))(
    'the %s shop name is 40 graphemes with an emoji and a combining mark',
    (_k, name) => {
      expect(graphemesOf(name)).toHaveLength(40);
      expect(name).toMatch(/\p{Extended_Pictographic}/u);
      expect(name).toMatch(/\p{M}/u);
    },
  );

  it('covers 3 locales x 2 shops x 2 price forms x 2 stock levels x 3 pickup days', () => {
    expect(worstCaseCases()).toHaveLength(72);
  });

  it('prints prices as long as a real offer plausibly does: 99999.99 old, 9999.99 new with it, 99999.99 alone', () => {
    // The offer DTO has no maximum price: a fixture with short prices lets a wording pass the save and fail at send.
    const cases = worstCaseCases();
    const widest = (pick: (facts: (typeof cases)[number]['facts']) => number | null) =>
      Math.max(
        ...cases.map(c => {
          const price = pick(c.facts);
          return price === null ? 0 : visibleLength(formatOfferPrice(price, c.facts.currency));
        }),
      );

    expect(widest(f => f.oldPrice)).toBe(visibleLength('99999.99 TND'));
    expect(widest(f => (f.oldPrice === null ? null : f.newPrice))).toBe(
      visibleLength('9999.99 TND'),
    );
    expect(widest(f => (f.oldPrice === null ? f.newPrice : null))).toBe(
      visibleLength('99999.99 TND'),
    );
  });

  it('prints the year on the far pickup date, its longest label', () => {
    const dated = worstCaseCases().filter(c => c.facts.pickupFrom.getUTCFullYear() === 2027);

    expect(dated).toHaveLength(24);
    for (const c of dated) {
      const push = renderFavoriteBack(
        FAVORITE_BACK_DEFAULT_COPY[c.choice.locale],
        c.facts,
        c.choice,
      );
      expect(push.body).toContain('2027');
    }
  });

  it.each(APP_LOCALES)('every default %s slot passes the template check', locale => {
    for (const slot of COPY_SLOTS) {
      expect([
        slot,
        checkTemplate(slotText(FAVORITE_BACK_DEFAULT_COPY[locale], slot), SLOT_RULES[slot]),
      ]).toEqual([slot, []]);
    }
  });

  it('the default copy passes every worst case', () => {
    expect(validateFavoriteBackCopy({})).toEqual([]);
  });

  it('the longest default body leaves room: the worst case is under 120', () => {
    const longest = Math.max(
      ...worstCaseCases().map(c =>
        visibleLength(
          renderFavoriteBack(FAVORITE_BACK_DEFAULT_COPY[c.choice.locale], c.facts, c.choice).body,
        ),
      ),
    );
    expect(longest).toBeLessThanOrEqual(120);
  });
});

describe('validateFavoriteBackCopy', () => {
  const allLocales = (slotOverride: (locale: 'en' | 'fr' | 'ar') => object) =>
    Object.fromEntries(APP_LOCALES.map(locale => [locale, slotOverride(locale)]));

  it('asks for every locale of a slot changed in one', () => {
    expect(
      validateFavoriteBackCopy({ fr: { phrases: { stockPlenty: '{left} paniers' } } }),
    ).toEqual([
      {
        field: 'copy.en.phrases.stockPlenty',
        code: 'NOTIFICATION_COPY_LOCALE_MISSING',
        params: { slot: 'stockPlenty', locale: 'en' },
      },
      {
        field: 'copy.ar.phrases.stockPlenty',
        code: 'NOTIFICATION_COPY_LOCALE_MISSING',
        params: { slot: 'stockPlenty', locale: 'ar' },
      },
    ]);
  });

  it.each([
    ['title', { title: 'HURRY {emoji}' }, 'NOTIFICATION_COPY_URGENCY_WORD', { word: 'hurry' }],
    ['title', { title: 'Back {emoji}' }, null, {}],
    ['title', { title: 'Free bag {emoji}' }, 'NOTIFICATION_COPY_FREE_WORD', { word: 'free' }],
    [
      'body',
      { body: '{shop}: {price}.' },
      'NOTIFICATION_COPY_TOKEN_REQUIRED',
      { token: '{pickup}' },
    ],
    // The saving token went with variant B: an admin who types it is refused.
    [
      'title',
      { title: 'Save {saving}' },
      'NOTIFICATION_COPY_TOKEN_NOT_ALLOWED',
      { token: '{saving}' },
    ],
    [
      'priceDiscount',
      { phrases: { priceDiscount: '{newPrice}' } },
      'NOTIFICATION_COPY_TOKEN_REQUIRED',
      { token: '{oldPrice}' },
    ],
    ['pickupTomorrow', { phrases: { pickupTomorrow: 'Tomorrow until {until}' } }, null, {}],
    ['title', { title: 'Back {emoji} \u{1F950}' }, 'NOTIFICATION_COPY_EMOJI', {}],
    ['title', { title: 'Back! Now!' }, 'NOTIFICATION_COPY_EXCLAMATION', {}],
    ['title', { title: 'Back at www.x.tn' }, 'NOTIFICATION_COPY_LINK', {}],
    ['title', { title: 'Back \u202Eagain' }, 'NOTIFICATION_COPY_HIDDEN_CHARACTERS', {}],
    ['title', { title: 'It is BACK' }, 'NOTIFICATION_COPY_CAPITALS', { word: 'BACK' }],
    ['title', { title: ' ' }, 'NOTIFICATION_COPY_EMPTY', {}],
    [
      'priceDiscount',
      { phrases: { priceDiscount: '\u2067{newPrice} instead of {oldPrice}\u2069' } },
      'NOTIFICATION_COPY_HIDDEN_CHARACTERS',
      {},
    ],
  ])('%s in every locale: %j -> %s', (slot, local, code, extra) => {
    const violations = validateFavoriteBackCopy(allLocales(() => local));

    if (code === null) {
      expect(violations).toEqual([]);
    } else {
      expect(violations).toContainEqual(
        expect.objectContaining({ code, params: { slot, locale: 'en', ...extra } }),
      );
      expect(violations.filter(v => v.code === code).map(v => v.params['locale'])).toEqual([
        'en',
        'fr',
        'ar',
      ]);
    }
  });

  it('refuses a body that only a long shop name pushes past 120', () => {
    const body =
      '{shop} - {price} - {stock} - {pickup} - a fresh surprise bag from the shop you saved';
    const violations = validateFavoriteBackCopy(allLocales(() => ({ body })));

    expect(violations).toContainEqual({
      field: 'copy.en.body',
      code: 'NOTIFICATION_COPY_TOO_LONG',
      params: { slot: 'body', locale: 'en', max: 120 },
    });
  });

  it('refuses a body that puts the shop or the price past the first 60', () => {
    const body =
      'A surprise bag of fresh bread and pastry is back for you at {shop}: {price}. {pickup}.';
    const violations = validateFavoriteBackCopy(allLocales(() => ({ body })));

    expect(violations).toContainEqual(
      expect.objectContaining({
        code: 'NOTIFICATION_COPY_LEAD_POSITION',
        params: { slot: 'body', locale: 'en', max: 60 },
      }),
    );
  });

  it('a phrase that overflows a frame is reported on the frame', () => {
    const pickupDate = 'Collect your bag on {date}, any time before {until}, at the counter';
    const violations = validateFavoriteBackCopy(allLocales(() => ({ phrases: { pickupDate } })));

    // en, 1000 bags, the discount: 9 + 4 + 24 (shop) + 2 + 32 (price) + 2 + 65 or 66 (this pickup, by the date label) + 1 > 120.
    expect(violations.map(v => [v.code, v.params['slot']])).toContainEqual([
      'NOTIFICATION_COPY_TOO_LONG',
      'body',
    ]);
  });

  it('reports each slot, locale and rule once, however many worst cases fail it', () => {
    const body = '{shop} {price} {stock} {pickup} '.concat('x'.repeat(100));
    const violations = validateFavoriteBackCopy(allLocales(() => ({ body })));
    const keys = violations.map(v => `${v.field}|${v.code}`);

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('validateFavoriteBackCopy: the exact violations, nothing more', () => {
  const everyLocale = (slot: object) => Object.fromEntries(APP_LOCALES.map(l => [l, slot]));
  const violation = (locale: string, slot: string, code: string, extra: object = {}) => ({
    field:
      slot.startsWith('title') || slot === 'body'
        ? `copy.${locale}.${slot}`
        : `copy.${locale}.phrases.${slot}`,
    code,
    params: { slot, locale, ...extra },
  });

  it('carries only the params a failure has: no token, word or max key when there is none', () => {
    expect(validateFavoriteBackCopy(everyLocale({ title: 'Back! Now!' }))).toStrictEqual(
      APP_LOCALES.map(locale => violation(locale, 'title', 'NOTIFICATION_COPY_EXCLAMATION')),
    );
    expect(validateFavoriteBackCopy(everyLocale({ title: 'Free bag' }))).toStrictEqual(
      APP_LOCALES.map(locale =>
        violation(locale, 'title', 'NOTIFICATION_COPY_FREE_WORD', { word: 'free' }),
      ),
    );
    expect(validateFavoriteBackCopy(everyLocale({ title: 'Back {store}' }))).toStrictEqual(
      APP_LOCALES.map(locale =>
        violation(locale, 'title', 'NOTIFICATION_COPY_TOKEN_NOT_ALLOWED', { token: '{store}' }),
      ),
    );
  });

  it('reports a rule once per slot and locale, with its first token', () => {
    expect(validateFavoriteBackCopy(everyLocale({ title: 'Back {a} {b}' }))).toStrictEqual(
      APP_LOCALES.map(locale =>
        violation(locale, 'title', 'NOTIFICATION_COPY_TOKEN_NOT_ALLOWED', { token: '{a}' }),
      ),
    );
  });

  it('stops at the template check: a slot refused there is not also rendered', () => {
    // Rendered, a body with no {shop} or {price} would also fail the lead position.
    const result = validateFavoriteBackCopy(everyLocale({ body: 'Back' }));

    expect(result.map(v => v.code)).not.toContain('NOTIFICATION_COPY_LEAD_POSITION');
    expect(result).toHaveLength(APP_LOCALES.length);
    expect(new Set(result.map(v => v.code))).toEqual(new Set(['NOTIFICATION_COPY_TOKEN_REQUIRED']));
  });

  it('names a wording that passes the template check but renders too long, with its limit', () => {
    const long = `{shop} {price} {pickup} ${'word '.repeat(30)}`.trim();
    const result = validateFavoriteBackCopy(everyLocale({ body: long }));

    expect(result.length).toBeGreaterThan(0);
    for (const found of result) {
      expect(found.code).toBe('NOTIFICATION_COPY_TOO_LONG');
      expect(found.params).toMatchObject({ slot: 'body', max: 120 });
    }
  });
});
