import { DateTime } from 'luxon';
import type { Types } from 'mongoose';

import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';
import type { OfferShortcutDto } from '../DTO/offer-shortcuts.dto';
import { OfferStatus, type OfferType, type PriceInfo } from '../schemas/offer.schema';

import { reactivationStateOf, type ReactivationRefs } from './offer-status-machine.util';

/**
 * The rules of the merchant's two shortcut lists (`GET /offers/my-offers/
 * shortcuts`): "Your usual offers" and "Repeat yesterday". Pure, so each is
 * proved over every `OfferStatus` without a database; `OffersService`
 * narrows its reads with the same rules and these decide.
 * Plan: `.claude/work/merchant-offer-shortcuts.md`, PR B.
 */

/** The most usual offers the row shows. The web renders whatever arrives. */
export const USUAL_OFFERS_MAX = 4;

/** The most offers "Repeat yesterday" lists; `truncated` says there were more. */
export const YESTERDAY_OFFERS_MAX = 50;

/** A usual offer's last window ended within this many days. */
export const USUAL_RECENCY_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether a merchant may put the offer back on sale now, as the Repeat modal shows it. */
export const REPEATABLE_VALUES = ['yes', 'on_sale', 'collecting'] as const;
export type Repeatable = (typeof REPEATABLE_VALUES)[number];

/**
 * `PATCH /offers/:id/reactivate`'s own judgement (`reactivationStateOf`) at
 * `now`: `on_sale` when the status machine refuses it (still on sale in its
 * window), `collecting` when a customer still holds a reservation on it,
 * `yes` otherwise. Suspended and draft offers never reach a shortcut list.
 */
export function repeatableOf(offer: ReactivationRefs, now: Date): Repeatable {
  const state = reactivationStateOf(offer, now);
  if (state === 'not_reactivatable') {
    return 'on_sale';
  }
  if (state === 'reserved') {
    return 'collecting';
  }
  return 'yes';
}

/** What the usual and yesterday rules read of an offer. */
export interface ShortcutCandidate extends ReactivationRefs {
  _id: { toString(): string };
  availableFrom?: unknown;
  comeback?: { seq?: unknown } | null | undefined;
  isDeleted?: unknown;
}

function instantOf(value: unknown): number {
  if (!(value instanceof Date) && typeof value !== 'string') {
    return Number.NaN;
  }
  return new Date(value).getTime();
}

/** `comeback.seq`, 0 for an offer that has never come back. */
export function comebackCountOf(offer: Pick<ShortcutCandidate, 'comeback'>): number {
  const seq = Number(offer.comeback?.seq ?? 0);
  return Number.isFinite(seq) ? seq : 0;
}

/**
 * The statuses a usual offer can be in: ended by time (EXPIRED, or ACTIVE
 * past its window before the expiry job marks it) or by stock (SOLD_OUT).
 * CANCELLED is left out (the merchant may have stopped making it), and so
 * are DRAFT (never on sale) and SUSPENDED (only an administrator lifts it).
 */
export const USUAL_STATUSES: readonly OfferStatus[] = [
  OfferStatus.EXPIRED,
  OfferStatus.SOLD_OUT,
  OfferStatus.ACTIVE,
];

/**
 * Whether an offer is one of the merchant's usual offers at `now`: not
 * deleted, reused at least once (`comeback.seq >= 1`), its last window ended
 * within `USUAL_RECENCY_DAYS`, no reservation still held, and ended (expired,
 * sold out, or active past its window). Reactivatable now, read literally:
 * one still being collected comes back once its orders end.
 */
export function isUsualCandidate(offer: ShortcutCandidate, now: Date): boolean {
  if (offer.isDeleted === true || comebackCountOf(offer) < 1) {
    return false;
  }
  if (Number(offer.reservedQuantity ?? 0) > 0) {
    return false;
  }
  const until = instantOf(offer.availableUntil);
  if (!(until >= usualRecencyCutoff(now).getTime())) {
    return false;
  }
  switch (offer.status) {
    case OfferStatus.EXPIRED:
    case OfferStatus.SOLD_OUT:
      return true;
    case OfferStatus.ACTIVE:
      return until <= now.getTime();
    default:
      return false;
  }
}

/** The oldest last window end a usual offer may have. */
export function usualRecencyCutoff(now: Date): Date {
  return new Date(now.getTime() - USUAL_RECENCY_DAYS * DAY_MS);
}

/** Byte order of the hex ids, which is ObjectId order. */
function compareIds(a: ShortcutCandidate, b: ShortcutCandidate): number {
  const left = a._id.toString();
  const right = b._id.toString();
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * Usual offers, most reused first: `comeback.seq` descending, then the most
 * recent `availableUntil`, then `_id` descending, so the order never depends
 * on how the database returned them.
 */
export function compareUsual(a: ShortcutCandidate, b: ShortcutCandidate): number {
  const bySeq = comebackCountOf(b) - comebackCountOf(a);
  if (bySeq !== 0) {
    return bySeq;
  }
  const byUntil = instantOf(b.availableUntil) - instantOf(a.availableUntil);
  if (byUntil !== 0 && !Number.isNaN(byUntil)) {
    return byUntil;
  }
  return compareIds(b, a);
}

/** The usual offers among `offers`, ranked and capped at `USUAL_OFFERS_MAX`. */
export function pickUsual<T extends ShortcutCandidate>(offers: readonly T[], now: Date): T[] {
  return offers
    .filter(offer => isUsualCandidate(offer, now))
    .sort(compareUsual)
    .slice(0, USUAL_OFFERS_MAX);
}

/**
 * Whether an offer in `status` belongs in "Repeat yesterday": everything a
 * merchant once put on sale, so not a draft, and not a suspended offer, which
 * only an administrator can bring back.
 */
export function isYesterdayStatus(status: unknown): boolean {
  return (
    Object.values(OfferStatus).some(known => known === status) &&
    status !== OfferStatus.DRAFT &&
    status !== OfferStatus.SUSPENDED
  );
}

/** The statuses "Repeat yesterday" lists, for the database filter. */
export const YESTERDAY_STATUSES: readonly OfferStatus[] =
  Object.values(OfferStatus).filter(isYesterdayStatus);

/**
 * The previous calendar day in Tunisia at `now`, as the instants it starts
 * and ends at (`end` is today's midnight in Tunisia). Counted with Luxon in
 * `BUSINESS_TIMEZONE`, never a fixed offset, so it holds whatever zone the
 * server runs in.
 */
export function previousTunisDay(now: Date): { start: Date; end: Date } {
  const todayStart = DateTime.fromJSDate(now).setZone(BUSINESS_TIMEZONE).startOf('day');
  return { start: todayStart.minus({ days: 1 }).toJSDate(), end: todayStart.toJSDate() };
}

/**
 * Both lists take only offers the merchant made by hand: one a Surprise Bag
 * listing made is put on sale again by its listing, never copied. A stored
 * null is "by hand" too.
 */
export const MADE_BY_HAND = Object.freeze({ listingId: null });

/** The fields a shortcut card is built from, and nothing else. */
export const SHORTCUT_FIELDS =
  '_id title type images pricing totalQuantity reservedQuantity availableFrom availableUntil pickupTimeSlots status comeback.seq establishmentId';

/** An offer as the shortcut reads return it (`SHORTCUT_FIELDS`, lean). */
export interface ShortcutRow extends ShortcutCandidate {
  _id: Types.ObjectId;
  title: string;
  type: OfferType;
  images?: unknown;
  pricing: PriceInfo;
  totalQuantity: number;
  availableFrom: Date;
  availableUntil: Date;
  pickupTimeSlots?: Array<{ startTime: string; endTime: string }>;
  status: OfferStatus;
  establishmentId: Types.ObjectId;
}

/** A date as an ISO string; an unreadable one passes through as its string form. */
function isoOf(value: unknown): string {
  const instant = instantOf(value);
  return Number.isNaN(instant) ? String(value) : new Date(instant).toISOString();
}

/**
 * The card a shortcut list sends for `row` at `now`: the first image only,
 * the pricing and pickup slots without their counters, the shop's name from
 * `shopNames` (by hex id; empty when it is not there), and `repeatableOf`.
 */
export function toOfferShortcut(
  row: ShortcutRow,
  shopNames: ReadonlyMap<string, string>,
  now: Date,
): OfferShortcutDto {
  const image = Array.isArray(row.images) ? (row.images as unknown[])[0] : undefined;
  const shopId = String(row.establishmentId);
  return {
    id: String(row._id),
    title: row.title,
    type: row.type,
    ...(typeof image === 'string' && image.length > 0 ? { image } : {}),
    pricing: {
      originalPrice: row.pricing.originalPrice,
      discountedPrice: row.pricing.discountedPrice,
      discountPercentage: row.pricing.discountPercentage,
      currency: row.pricing.currency,
    },
    totalQuantity: row.totalQuantity,
    availableFrom: isoOf(row.availableFrom),
    availableUntil: isoOf(row.availableUntil),
    pickupTimeSlots: (row.pickupTimeSlots ?? []).map(slot => ({
      startTime: slot.startTime,
      endTime: slot.endTime,
    })),
    status: row.status,
    comebackCount: comebackCountOf(row),
    establishment: { id: shopId, name: shopNames.get(shopId) ?? '' },
    repeatable: repeatableOf(row, now),
  };
}
