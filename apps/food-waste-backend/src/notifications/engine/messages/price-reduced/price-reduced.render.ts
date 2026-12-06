import { formatOfferPrice } from '@foodwaste/shared';

import type { AppLocale } from '../../../../common/i18n/request-locale';
import { checkNotification, type RenderedText } from '../../copy/copy-guard';
import { clockOf, dayLabelOf, isolate } from '../../copy/copy-format';
import { truncateGraphemes, visibleLength } from '../../copy/graphemes';
import { pickupPhraseOf } from '../../copy/pickup-phrase';
import type { HandlerCompose } from '../message-handler';

import { PRICE_REDUCED_DEFAULT_COPY, type PriceReducedLocaleCopy } from './price-reduced.copy';
import type { PriceReducedFacts } from './price-reduced.facts';

/** A shop name longer than this is cut, with an ellipsis (favourite-back's limit). */
export const PRICE_REDUCED_SHOP_MAX = 24;
/** A bag name longer than this is cut, so the body stays inside its limit in every language. */
export const PRICE_REDUCED_BAG_MAX = 20;

/** Private-use marks placed after `{shop}` and the price while measuring; never sent. */
const SHOP_MARK = '';
const PRICE_MARK = '';
const MARKS = /[]/g;
const TOKEN = /\{([^{}]*)\}/g;

export interface PriceReducedChoice {
  locale: AppLocale;
  now: Date;
}

/** Unknown tokens stay as typed, so the masked check finds them. */
const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(TOKEN, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? (values[name] ?? whole) : whole,
  );

const leadEnd = (body: string, mark: string): number | null => {
  const at = body.indexOf(mark);
  return at < 0 ? null : visibleLength(body.slice(0, at).replace(MARKS, ''));
};

/**
 * One push from one locale's copy. Pure: same copy, facts and choice, same
 * text. Money is printed as favourite-back prints it (`formatOfferPrice`,
 * what the offer screen shows); every value is isolated in Arabic, the shop
 * and bag names in every language.
 */
export function renderPriceReduced(
  copy: PriceReducedLocaleCopy,
  facts: PriceReducedFacts,
  choice: PriceReducedChoice,
): RenderedText {
  const local = (value: string) => (choice.locale === 'ar' ? isolate(value) : value);
  const shop = isolate(truncateGraphemes(facts.shopName, PRICE_REDUCED_SHOP_MAX));
  const bag = isolate(truncateGraphemes(facts.bagName, PRICE_REDUCED_BAG_MAX));
  const price = local(formatOfferPrice(facts.newPrice, facts.currency));
  const pickup = pickupPhraseOf(facts.pickupFrom, facts.pickupUntil, choice.now);
  const pickupValues: Record<string, string> = {
    until: local(clockOf(pickup.until)),
    ...(pickup.slot === 'pickupTomorrow' ? { from: local(clockOf(pickup.from)) } : {}),
    ...(pickup.slot === 'pickupDate'
      ? { date: local(dayLabelOf(pickup.date, choice.locale, choice.now)) }
      : {}),
  };

  const build = (masked: boolean) => {
    const v = (value: string) => (masked ? 'x' : value);
    const values: Record<string, string> = {
      shop: `${v(shop)}${SHOP_MARK}`,
      price: `${v(price)}${PRICE_MARK}`,
      bag: v(bag),
      pickup: fill(
        copy.pickup[pickup.slot],
        Object.fromEntries(Object.entries(pickupValues).map(([key, value]) => [key, v(value)])),
      ),
    };
    return { title: fill(copy.title, values), body: fill(copy.body, values) };
  };

  const plain = build(false);
  const masked = build(true);
  return {
    title: plain.title.replace(MARKS, ''),
    body: plain.body.replace(MARKS, ''),
    masked: { title: masked.title.replace(MARKS, ''), body: masked.body.replace(MARKS, '') },
    leadEnds: { shop: leadEnd(plain.body, SHOP_MARK), price: leadEnd(plain.body, PRICE_MARK) },
  };
}

/**
 * Send time: the default wording in the person's locale, checked whole by
 * the guard. There is no admin wording in v1, so the only failure is a code
 * bug the worst-case spec should have caught.
 */
export function composePriceReduced(
  facts: PriceReducedFacts,
  choice: PriceReducedChoice,
): HandlerCompose {
  const rendered = renderPriceReduced(PRICE_REDUCED_DEFAULT_COPY[choice.locale], facts, choice);
  const failures = checkNotification(rendered);
  return failures.length === 0
    ? { ok: true, rendered, copySource: 'default', rejected: [] }
    : { ok: false, failures };
}
