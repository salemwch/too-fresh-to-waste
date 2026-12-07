/**
 * The "price reduced" wording, en / fr / ar, through the one push-wording
 * guard: each default slot as a template, and every worst-case render (the
 * longest names, Latin and Arabic, the longest price, every pickup day) as
 * the phone would show it.
 */
import { APP_LOCALES } from '../../../../../common/i18n/request-locale';
import { checkNotification, checkTemplate } from '../../../copy/copy-guard';
import { FSI, PDI } from '../../../copy/graphemes';
import {
  PRICE_REDUCED_DEFAULT_COPY,
  PRICE_REDUCED_SLOT_RULES,
  type PriceReducedSlot,
  priceReducedSlotText,
} from '../price-reduced.copy';
import type { PriceReducedFacts } from '../price-reduced.facts';
import { priceReducedWorstCases } from '../price-reduced.fixtures';
import { composePriceReduced, renderPriceReduced } from '../price-reduced.render';

const SLOTS = Object.keys(PRICE_REDUCED_SLOT_RULES) as PriceReducedSlot[];
const I = (text: string) => `${FSI}${text}${PDI}`;

/** 11:00 in Tunis. */
const NOW = new Date('2026-10-29T10:00:00.000Z');
const FACTS: PriceReducedFacts = {
  offerId: '64b7f0c2a1b2c3d4e5f60718',
  shopId: '64b7f0c2a1b2c3d4e5f60719',
  shopName: 'Le Délice',
  bagName: 'Surprise bag',
  newPrice: 4.25,
  currency: 'TND',
  pickupFrom: new Date('2026-10-29T09:00:00.000Z'),
  // 18:30 in Tunis.
  pickupUntil: new Date('2026-10-29T17:30:00.000Z'),
  ownerIds: [],
};

describe('price-reduced wording', () => {
  describe.each(APP_LOCALES)('%s', locale => {
    const copy = PRICE_REDUCED_DEFAULT_COPY[locale];

    it.each(SLOTS)('the default %s passes the template guard', slot => {
      expect(
        checkTemplate(priceReducedSlotText(copy, slot), PRICE_REDUCED_SLOT_RULES[slot]),
      ).toEqual([]);
    });

    it('never says "dropped", and carries no emoji', () => {
      const text = `${copy.title} ${copy.body}`;
      expect(text.toLowerCase()).not.toMatch(/drop|baiss|انخفض/u);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    });
  });

  it.each([
    ['a free word', ' gratuit', 'free_word'],
    ['an urgency word', ' vite', 'urgency_word'],
    ['a link', ' www.x.tn', 'link'],
    ['a bidi override', ' ‮', 'hidden_characters'],
    ['shouting', ' VITE', 'capitals'],
  ])('the body rule refuses %s added to the default', (_label, added, failure) => {
    const text = `${PRICE_REDUCED_DEFAULT_COPY.en.body}${added}`;
    expect(checkTemplate(text, PRICE_REDUCED_SLOT_RULES.body).map(f => f.rule)).toContain(failure);
  });

  it('the body needs the shop, the price and the pickup; the title the shop', () => {
    expect([...PRICE_REDUCED_SLOT_RULES.body.required].sort()).toEqual(['pickup', 'price', 'shop']);
    expect(PRICE_REDUCED_SLOT_RULES.title.required).toEqual(['shop']);
  });

  it('every worst case passes the guard whole (36 renders)', () => {
    const cases = priceReducedWorstCases();
    expect(cases).toHaveLength(36);
    const failing = cases
      .map(({ facts, choice }) => ({
        choice,
        failures: checkNotification(
          renderPriceReduced(PRICE_REDUCED_DEFAULT_COPY[choice.locale], facts, choice),
        ),
      }))
      .filter(entry => entry.failures.length > 0);
    expect(failing).toEqual([]);
  });

  it('words a push in English with the shop, the new price as the offer screen prints it, and the bag', () => {
    const composed = composePriceReduced(FACTS, { locale: 'en', now: NOW });

    expect(composed).toMatchObject({ ok: true, copySource: 'default', rejected: [] });
    if (!composed.ok) {
      throw new Error('not composed');
    }
    expect(composed.rendered.title).toBe(`Price reduced at ${I('Le Délice')}`);
    expect(composed.rendered.body).toBe(
      `${I('Le Délice')}: now 4.25 TND for ${I('Surprise bag')}. Pickup today until 18:30.`,
    );
  });

  it('words it in French', () => {
    const composed = composePriceReduced(FACTS, { locale: 'fr', now: NOW });

    if (!composed.ok) {
      throw new Error('not composed');
    }
    expect(composed.rendered.title).toBe(`Prix réduit chez ${I('Le Délice')}`);
    expect(composed.rendered.body).toBe(
      `${I('Le Délice')} : désormais 4.25 TND pour ${I('Surprise bag')}. Retrait aujourd’hui jusqu’à 18:30.`,
    );
  });

  it('words it in Arabic with every value isolated, so a Latin price keeps its order in RTL', () => {
    const composed = composePriceReduced(FACTS, { locale: 'ar', now: NOW });

    if (!composed.ok) {
      throw new Error('not composed');
    }
    expect(composed.rendered.title).toBe(`تم تخفيض السعر في ${I('Le Délice')}`);
    expect(composed.rendered.body).toBe(
      `${I('Le Délice')}: السعر الآن ${I('4.25 TND')} لـ${I('Surprise bag')}. الاستلام اليوم حتى ${I('18:30')}.`,
    );
  });

  it('cuts a long shop and bag name with an ellipsis', () => {
    const composed = composePriceReduced(
      { ...FACTS, shopName: `${'A'.repeat(10)} ${'b'.repeat(30)}`, bagName: 'c'.repeat(30) },
      { locale: 'en', now: NOW },
    );

    if (!composed.ok) {
      throw new Error('not composed');
    }
    expect(composed.rendered.body).toContain(I(`${'c'.repeat(19)}…`));
    expect(composed.rendered.title).toContain('…');
  });

  it('refuses to send a wording the guard fails (a price that pushes the body too long)', () => {
    const composed = composePriceReduced(
      { ...FACTS, newPrice: 1e20, shopName: 'x'.repeat(40), bagName: 'y'.repeat(40) },
      { locale: 'fr', now: NOW },
    );

    expect(composed.ok).toBe(false);
  });
});
