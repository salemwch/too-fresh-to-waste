import { formatOfferPrice } from '@foodwaste/shared';

import type { AppLocale } from '../../../../common/i18n/request-locale';
import {
  checkNotification,
  checkTemplate,
  type GuardFailure,
  type RenderedText,
} from '../../copy/copy-guard';
import { centsOf, clockOf, dayLabelOf, isolate } from '../../copy/copy-format';
import { establishmentEmojiOf } from '../../copy/establishment-emoji';
import { truncateGraphemes, visibleLength } from '../../copy/graphemes';
import { pickupPhraseOf } from '../../copy/pickup-phrase';

import { FAVORITE_BACK_DEFAULT_COPY } from './favorite-back.copy';
import type { FavoriteBackFacts } from './favorite-back.facts';
import {
  type CopyOverride,
  type CopySlot,
  type LocaleCopy,
  type MessageCopy,
  overrideText,
  type PhraseSlot,
  SLOT_RULES,
  withSlot,
} from './favorite-back.slots';

/** A shop name longer than this is cut, with an ellipsis, so the price stays in view. */
const SHOP_NAME_MAX = 24;

/** Private-use marks placed after `{shop}` and the new price while measuring; never sent. */
const SHOP_MARK = '\uE000';
const PRICE_MARK = '\uE001';
const MARKS = /[\uE000\uE001]/g;
const TOKEN = /\{([^{}]*)\}/g;

export interface RenderChoice {
  locale: AppLocale;
  now: Date;
  scarcityMaxLeft: number;
}

export interface RenderedNotification extends RenderedText {
  /** The slots this push used, in frame, price, stock, pickup order. */
  slots: readonly CopySlot[];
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

/** One push from one locale's copy. Pure: same copy, facts and choice, same text. */
export function renderFavoriteBack(
  copy: LocaleCopy,
  facts: FavoriteBackFacts,
  choice: RenderChoice,
): RenderedNotification {
  // Every value is isolated in Arabic; the shop name in every language (an
  // Arabic name inside French, a Latin one inside Arabic).
  const local = (value: string) => (choice.locale === 'ar' ? isolate(value) : value);
  const shop = isolate(truncateGraphemes(facts.shopName, SHOP_NAME_MAX));
  const newPrice = local(formatOfferPrice(facts.newPrice, facts.currency));
  // A discount only when the old price prints strictly above the new one (cents as printed; the facts loader compares the same way).
  const hasDiscount = facts.oldPrice !== null && centsOf(facts.oldPrice) > centsOf(facts.newPrice);
  const oldPrice =
    facts.oldPrice === null || !hasDiscount
      ? null
      : local(formatOfferPrice(facts.oldPrice, facts.currency));
  const priceSlot: PhraseSlot = oldPrice === null ? 'priceOnly' : 'priceDiscount';
  const stockSlot: PhraseSlot =
    facts.bagsLeft <= choice.scarcityMaxLeft ? 'stockScarce' : 'stockPlenty';
  const pickup = pickupPhraseOf(facts.pickupFrom, facts.pickupUntil, choice.now);
  const pickupValues: Record<string, string> = {
    until: local(clockOf(pickup.until)),
    ...(pickup.slot === 'pickupTomorrow' ? { from: local(clockOf(pickup.from)) } : {}),
    ...(pickup.slot === 'pickupDate'
      ? { date: local(dayLabelOf(pickup.date, choice.locale, choice.now)) }
      : {}),
  };
  const emoji = establishmentEmojiOf(facts.establishmentType);

  const build = (masked: boolean) => {
    const v = (value: string) => (masked ? 'x' : value);
    const values: Record<string, string> = {
      shop: `${v(shop)}${SHOP_MARK}`,
      price: fill(copy.phrases[priceSlot], {
        newPrice: `${v(newPrice)}${PRICE_MARK}`,
        ...(oldPrice !== null ? { oldPrice: v(oldPrice) } : {}),
      }),
      stock: fill(copy.phrases[stockSlot], { left: v(local(String(facts.bagsLeft))) }),
      pickup: fill(
        copy.phrases[pickup.slot],
        Object.fromEntries(Object.entries(pickupValues).map(([key, value]) => [key, v(value)])),
      ),
      emoji,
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
    slots: ['title', 'body', priceSlot, stockSlot, pickup.slot],
  };
}

interface RejectedSlot {
  /** An admin slot refused alone, or 'notification' when the admin wording as a whole failed. */
  slot: CopySlot | 'notification';
  failures: readonly GuardFailure[];
}

type ComposeResult =
  | {
      ok: true;
      rendered: RenderedNotification;
      copySource: 'admin' | 'default';
      rejected: readonly RejectedSlot[];
    }
  | { ok: false; failures: readonly GuardFailure[] };

/**
 * Send time. Each slot this push uses takes the admin's text when it passes
 * the template check, else the default; the push is then checked whole, and
 * falls back to the default wording when the admin's fails. Only a default
 * that fails (a code bug the worst-case spec should have caught) stops it.
 */
export function composeFavoriteBack(
  facts: FavoriteBackFacts,
  choice: RenderChoice,
  override: CopyOverride | undefined,
  defaults: MessageCopy = FAVORITE_BACK_DEFAULT_COPY,
): ComposeResult {
  const base = defaults[choice.locale];
  const plain = renderFavoriteBack(base, facts, choice);
  const rejected: RejectedSlot[] = [];
  let copy = base;
  let usesAdmin = false;
  for (const slot of plain.slots) {
    const text = overrideText(override, choice.locale, slot);
    if (text === undefined) {
      continue;
    }
    const failures = checkTemplate(text, SLOT_RULES[slot]);
    if (failures.length > 0) {
      rejected.push({ slot, failures });
      continue;
    }
    copy = withSlot(copy, slot, text);
    usesAdmin = true;
  }
  if (usesAdmin) {
    const rendered = renderFavoriteBack(copy, facts, choice);
    const failures = checkNotification(rendered);
    if (failures.length === 0) {
      return { ok: true, rendered, copySource: 'admin', rejected };
    }
    rejected.push({ slot: 'notification', failures });
  }
  const failures = checkNotification(plain);
  return failures.length === 0
    ? { ok: true, rendered: plain, copySource: 'default', rejected }
    : { ok: false, failures };
}
