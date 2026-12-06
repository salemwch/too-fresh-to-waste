/**
 * What no setting reaches. The settings are a closed list; the copy is words
 * inside slots whose tokens, required tokens and forbidden patterns are code.
 * Walks every slot, so a slot added later is covered the day it is added.
 */
import { OfferSchema } from '../../../../offers/schemas/offer.schema';
import { checkTemplate } from '../../copy/copy-guard';
import { FAVORITE_BACK_DEFAULT_COPY } from '../../messages/favorite-back/favorite-back.copy';
import {
  FIXTURE_PLENTY_LEFT,
  FIXTURE_SCARCE_LEFT,
} from '../../messages/favorite-back/favorite-back.fixtures';
import {
  COPY_SLOTS,
  FRAME_SLOTS,
  SLOT_RULES,
  slotText,
} from '../../messages/favorite-back/favorite-back.slots';
import {
  APP_PICKUP_DATE_LEAD_MS,
  DEFAULT_ENGINE_SETTINGS,
  NUMERIC_SETTING_BOUNDS,
  QUIET_HOURS_BOUNDS,
  quietHoursProblem,
} from '../engine-settings';

const FRAME_TOKENS = ['shop', 'price', 'stock', 'pickup', 'emoji'];
const PHRASE_TOKENS = ['newPrice', 'oldPrice', 'left', 'until', 'from', 'date'];

describe('engine invariants', () => {
  it('the settings are exactly this list: a new one is a reviewed change', () => {
    expect(Object.keys(DEFAULT_ENGINE_SETTINGS).sort()).toEqual(
      [
        'maxPromotionalPerDay',
        'maxWaves',
        'minMinutesBeforePickupEnds',
        'peoplePerBag',
        'quietHours',
        'scarcityMaxLeft',
        'settleMinutes',
        'types',
        'waveIntervalMinutes',
      ].sort(),
    );
    expect(Object.keys(DEFAULT_ENGINE_SETTINGS.types)).toEqual(['favorite_back', 'price_reduced']);
    expect(Object.keys(DEFAULT_ENGINE_SETTINGS.types.favorite_back)).toEqual(['enabled']);
    expect(DEFAULT_ENGINE_SETTINGS.types.price_reduced).toEqual({ enabled: true });
  });

  it('quiet hours cannot be switched off: every allowed window is at least 8 hours', () => {
    const hhmm = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const wrong: string[] = [];
    // Every minute of the start and end ranges, and one minute either side of each.
    for (let start = 20 * 60 - 1; start < 24 * 60; start++) {
      for (let end = 6 * 60 - 1; end <= 10 * 60 + 1; end++) {
        const allowed = quietHoursProblem({ start: hhmm(start), end: hhmm(end) }) === null;
        const inRange = start >= 20 * 60 && end >= 6 * 60 && end <= 10 * 60;
        if (allowed !== (inRange && 24 * 60 - start + end >= QUIET_HOURS_BOUNDS.minMinutes)) {
          wrong.push(`${hhmm(start)}-${hhmm(end)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('the pickup cutoff floor is above the 2 minutes the app adds to a pickup time', () => {
    // apps/mobile/src/features/orders/screens/CheckoutScreen.tsx:451
    expect(APP_PICKUP_DATE_LEAD_MS).toBe(2 * 60_000);
    expect(NUMERIC_SETTING_BOUNDS.minMinutesBeforePickupEnds.min * 60_000).toBeGreaterThan(
      APP_PICKUP_DATE_LEAD_MS,
    );
  });

  it('the worst cases use the highest scarcity limit and the most bags an offer can hold', () => {
    expect(FIXTURE_SCARCE_LEFT).toBe(NUMERIC_SETTING_BOUNDS.scarcityMaxLeft.max);
    expect(OfferSchema.path('totalQuantity').options['max']).toBe(FIXTURE_PLENTY_LEFT);
  });

  describe.each(COPY_SLOTS)('slot %s', slot => {
    const rule = SLOT_RULES[slot];
    const text = slotText(FAVORITE_BACK_DEFAULT_COPY.en, slot);

    it('allows only code tokens, and requires only allowed ones', () => {
      const known = FRAME_SLOTS.includes(slot as never) ? FRAME_TOKENS : PHRASE_TOKENS;
      expect(rule.allowed.filter(token => !known.includes(token))).toEqual([]);
      expect(rule.required.filter(token => !rule.allowed.includes(token))).toEqual([]);
    });

    it('allows urgency words only where the stock makes them true', () => {
      expect(rule.urgency).toBe(slot === 'stockScarce');
    });

    it.each([
      ['a free word', ' gratuit', 'free_word'],
      ['a link', ' www.x.tn', 'link'],
      ['a bidi override', ' \u202E', 'hidden_characters'],
      ['a bidi isolate', ' \u2066', 'hidden_characters'],
      ['a second emoji', ' \u{1F950}\u{1F950}', 'emoji'],
      ['shouting', ' VITE', 'capitals'],
    ])('refuses %s added to its default text', (_label, added, failure) => {
      expect(checkTemplate(`${text}${added}`, rule).map(f => f.rule)).toContain(failure);
    });
  });

  it('the body needs the shop, the price and the pickup', () => {
    expect([...SLOT_RULES.body.required].sort()).toEqual(['pickup', 'price', 'shop']);
  });
});
