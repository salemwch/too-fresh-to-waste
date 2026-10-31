import { OFFER_PRICE_CASES } from '@foodwaste/shared';

import { FSI, PDI } from '../../../copy/graphemes';
import { FAVORITE_BACK_DEFAULT_COPY } from '../favorite-back.copy';
import type { FavoriteBackFacts } from '../favorite-back.facts';
import {
  composeFavoriteBack,
  renderFavoriteBack,
  type RenderChoice,
} from '../favorite-back.render';

const I = (value: string) => `${FSI}${value}${PDI}`;
const NOW = new Date('2026-10-29T10:00:00.000Z'); // 11:00 in Tunis

const facts = (over: Partial<FavoriteBackFacts> = {}): FavoriteBackFacts => ({
  offerId: '64b7f0c2a1b2c3d4e5f60718',
  shopName: 'Chez Ali',
  establishmentType: 'bakery',
  newPrice: 7,
  oldPrice: 20,
  currency: 'TND',
  bagsLeft: 3,
  pickupFrom: new Date('2026-10-29T16:00:00.000Z'),
  pickupUntil: new Date('2026-10-29T18:00:00.000Z'),
  ownerIds: [],
  ...over,
});
const choice = (over: Partial<RenderChoice> = {}): RenderChoice => ({
  locale: 'en',
  now: NOW,
  scarcityMaxLeft: 5,
  ...over,
});
const render = (f: Partial<FavoriteBackFacts> = {}, c: Partial<RenderChoice> = {}) =>
  renderFavoriteBack(FAVORITE_BACK_DEFAULT_COPY[c.locale ?? 'en'], facts(f), choice(c));

describe('renderFavoriteBack', () => {
  it('fills the wording in English from the facts', () => {
    const push = render();

    expect(push.title).toBe('Your saved bag is back \u{1F950}');
    expect(push.body).toBe(
      `Only 3 left at ${I('Chez Ali')}: 7.00 TND instead of 20.00 TND. Pickup today until 19:00.`,
    );
    expect(push.slots).toEqual(['title', 'body', 'priceDiscount', 'stockScarce', 'pickupToday']);
  });

  it('measures where the shop and the new price end, without the isolates', () => {
    expect(render().leadEnds).toEqual({ shop: 23, price: 33 });
  });

  it('without an old price, says the new price alone', () => {
    const push = render({ oldPrice: null });

    expect(push.slots).toContain('priceOnly');
    expect(push.body).toBe(`Only 3 left at ${I('Chez Ali')}: 7.00 TND. Pickup today until 19:00.`);
  });

  // The shared table the OfferDetails test iterates too: the push prints each
  // price exactly as the screen it opens does.
  it.each(OFFER_PRICE_CASES)(
    'prints $amount $currency as the offer screen does: $printed',
    ({ amount, currency, printed }) => {
      const push = render({ newPrice: amount, oldPrice: null, currency });

      expect(push.body).toBe(
        `Only 3 left at ${I('Chez Ali')}: ${printed}. Pickup today until 19:00.`,
      );
    },
  );

  it.each([
    ['equal to the new price', 7],
    ['below the new price', 5],
    ['equal in cents despite float noise', 7.000000001],
  ])('an old price %s is not a discount: the new price alone', (_label, oldPrice) => {
    const push = render({ oldPrice });

    expect(push.slots).toContain('priceOnly');
    expect(push.slots).not.toContain('priceDiscount');
    expect(push.body).toBe(`Only 3 left at ${I('Chez Ali')}: 7.00 TND. Pickup today until 19:00.`);
  });

  it.each([
    [1.115, 1.11],
    [2.675, 2.67],
  ])('an old price %p printed the same as the new %p is not a discount', (oldPrice, newPrice) => {
    const push = render({ oldPrice, newPrice });
    const printed = `${newPrice.toFixed(2)} TND`;

    expect(push.slots).toContain('priceOnly');
    expect(push.body).toBe(
      `Only 3 left at ${I('Chez Ali')}: ${printed}. Pickup today until 19:00.`,
    );
  });

  it('an old price one cent above the new price is a discount', () => {
    expect(render({ oldPrice: 7.01 }).slots).toContain('priceDiscount');
  });

  it.each([
    [5, 'stockScarce', 'Only 5 left'],
    [6, 'stockPlenty', '6 bags'],
    [1, 'stockScarce', 'Only 1 left'],
  ])('%p bags left with a limit of 5 reads "%s"', (bagsLeft, slot, words) => {
    const push = render({ bagsLeft });

    expect(push.slots).toContain(slot);
    expect(push.body.startsWith(words)).toBe(true);
  });

  it.each([
    [
      'tomorrow',
      '2026-10-30T08:00:00.000Z',
      '2026-10-30T11:00:00.000Z',
      'Pickup tomorrow 09:00-12:00',
    ],
    [
      'a later day',
      '2026-11-02T08:00:00.000Z',
      '2026-11-02T11:00:00.000Z',
      'Pickup 2 Nov until 12:00',
    ],
    [
      'overnight',
      '2026-10-29T21:00:00.000Z',
      '2026-10-30T00:30:00.000Z',
      'Pickup 30 Oct until 01:30',
    ],
  ])('names the pickup %s', (_label, from, until, words) => {
    expect(render({ pickupFrom: new Date(from), pickupUntil: new Date(until) }).body).toContain(
      words,
    );
  });

  it('isolates every value in Arabic, and keeps Latin digits', () => {
    const push = render({}, { locale: 'ar' });

    expect(push.title).toBe('عرضك المفضل رجع \u{1F950}');
    expect(push.body).toBe(
      `بقي ${I('3')} فقط في ${I('Chez Ali')}: ${I('7.00 TND')} بدل ${I('20.00 TND')}. الاستلام اليوم حتى ${I('19:00')}.`,
    );
  });

  it('isolates an Arabic shop name inside French', () => {
    expect(render({ shopName: 'مخبزة النجمة' }, { locale: 'fr' }).body).toContain(
      `chez ${I('مخبزة النجمة')} :`,
    );
  });

  it('cuts a long shop name to 24 graphemes, the ellipsis included', () => {
    const push = render({ shopName: 'Boulangerie Patisserie du Grand Lac' });

    expect(push.body).toContain(I('Boulangerie Patisserie…'));
  });

  it('masks every value and keeps the emoji, so the checks never read a shop name', () => {
    const push = render({ shopName: 'FREE!! \u{1F950}' });

    expect(push.masked.title).toBe('Your saved bag is back \u{1F950}');
    expect(push.masked.body).toBe('Only x left at x: x instead of x. Pickup today until x.');
  });

  it('prints the shop type emoji, or the bag for an unknown type', () => {
    expect(render({ establishmentType: 'cafe' }).title).toBe('Your saved bag is back ☕');
    expect(render({ establishmentType: 'spaceship' }).title).toBe(
      'Your saved bag is back \u{1F6CD}\uFE0F',
    );
  });
});

describe('composeFavoriteBack', () => {
  it('uses the code wording when there is no override', () => {
    const result = composeFavoriteBack(facts(), choice(), undefined);

    expect(result).toMatchObject({ ok: true, copySource: 'default', rejected: [] });
  });

  it("uses the admin's wording for the slots it wrote", () => {
    const result = composeFavoriteBack(facts(), choice(), {
      en: { title: 'Back in stock {emoji}' },
    });

    expect(result).toMatchObject({ ok: true, copySource: 'admin', rejected: [] });
    expect(result.ok && result.rendered.title).toBe('Back in stock \u{1F950}');
  });

  it('replaces only a failing admin slot with the default, and reports it', () => {
    const result = composeFavoriteBack(facts(), choice(), {
      en: { title: 'HURRY {emoji}', phrases: { pickupToday: 'Collect today before {until}' } },
    });

    expect(result.ok && result.rendered.title).toBe('Your saved bag is back \u{1F950}');
    expect(result.ok && result.rendered.body).toContain('Collect today before 19:00');
    expect(result).toMatchObject({
      ok: true,
      copySource: 'admin',
      rejected: [
        {
          slot: 'title',
          failures: expect.arrayContaining([{ rule: 'urgency_word', word: 'hurry' }]),
        },
      ],
    });
  });

  it('falls back to the whole default when the admin wording renders too long', () => {
    const result = composeFavoriteBack(facts(), choice(), {
      en: { body: `{shop}: {price}. {pickup}. ${'Fresh bread and pastries. '.repeat(5)}` },
    });

    expect(result).toMatchObject({
      ok: true,
      copySource: 'default',
      rejected: [
        {
          slot: 'notification',
          failures: [expect.objectContaining({ rule: 'too_long', part: 'body' })],
        },
      ],
    });
  });

  it('refuses to send when even the default fails', () => {
    const broken = {
      ...FAVORITE_BACK_DEFAULT_COPY,
      en: {
        ...FAVORITE_BACK_DEFAULT_COPY.en,
        title: 't'.repeat(51),
        body: '{shop} {price} {pickup}',
      },
    };

    expect(composeFavoriteBack(facts(), choice(), undefined, broken)).toEqual({
      ok: false,
      failures: [{ rule: 'too_long', part: 'title', max: 50 }],
    });
  });
});

describe('renderFavoriteBack: the measuring marks never reach the push', () => {
  // The private-use marks that sit after {shop} and the new price while measuring.
  const MARKS = /[\uE000\uE001]/;
  const copy = {
    ...FAVORITE_BACK_DEFAULT_COPY['en'],
    title: '{shop} {price}',
    body: '{shop} {price} {pickup}',
  };

  it('strips them from the title, the body and both masked copies', () => {
    const push = renderFavoriteBack(copy, facts(), choice());
    for (const text of [push.title, push.body, push.masked.title, push.masked.body]) {
      expect(text).not.toMatch(MARKS);
    }
    expect(push.title).toBe(`${I('Chez Ali')} 7.00 TND instead of 20.00 TND`);
    expect(push.masked.title).toBe('x x instead of x');
  });
});

describe('renderFavoriteBack: lead positions for a body without the shop or the price', () => {
  it.each([
    ['no {shop}', '{price} {pickup}', { shop: false, price: true }],
    ['no {price}', '{shop} {pickup}', { shop: true, price: false }],
    ['neither', '{pickup}', { shop: false, price: false }],
  ])('%s: that end is null, never a position', (_label, body, expected) => {
    const push = renderFavoriteBack(
      { ...FAVORITE_BACK_DEFAULT_COPY['en'], body },
      facts(),
      choice(),
    );
    expect(push.leadEnds.shop === null).toBe(!expected.shop);
    expect(push.leadEnds.price === null).toBe(!expected.price);
  });
});
