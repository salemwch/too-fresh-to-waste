/**
 * The decisions the offer details screen makes from an offer, kept out of the
 * component so each can be checked across every case (DESIGN.md §19-E43).
 */

import { haversineKm } from '@/utils/geo';
import { TUNIS_TIME_ZONE } from '@/utils/tunisCalendar';

import { isOfferActive, OfferStatus } from '../types/offer.types';

import type { Offer } from '../types/offer.types';

/**
 * What the footer offers: the stepper and the reserve button, an "Opens at"
 * button for an offer that has not started, or the sold out button for
 * anything else (sold out, ended, paused). The same rules the reserve button
 * had before the redesign.
 */
export type ReserveState =
  | { kind: 'reserve'; maxQuantity: number }
  | { kind: 'opensAt'; time: string }
  | { kind: 'soldOut' };

export function reserveState(offer: Offer, now: Date = new Date()): ReserveState {
  const available = offer.availableQuantity ?? 0;
  if (isOfferActive(offer) && available > 0) {
    return { kind: 'reserve', maxQuantity: available };
  }
  const startsAt = new Date(offer.availableFrom);
  const notStarted =
    offer.status === OfferStatus.ACTIVE &&
    offer.isActive &&
    offer.isExpired !== true &&
    offer.isSoldOut !== true &&
    now < startsAt;
  // An unparseable start never gets here (`now < Invalid Date` is false); a
  // runtime that cannot format the time falls back to sold out, as before.
  if (notStarted) {
    const time = tunisTime(startsAt);
    if (time !== null) return { kind: 'opensAt', time };
  }
  return { kind: 'soldOut' };
}

/**
 * True only when the offer ran out of bags while open: live now (active or
 * sold out by status, not paused, inside its window) with no bag left. What
 * "It went fast" says. Ended, expired, paused, withdrawn (suspended,
 * cancelled, draft) and not-yet-open offers also get the sold out footer from
 * `reserveState`, but nobody was quicker there. An unparseable window is never
 * open (`now >= Invalid Date` is false); a missing bag count with no sold out
 * flag is not "no bags left".
 */
export function isSoldOutByStock(offer: Offer, now: Date = new Date()): boolean {
  const noBagLeft =
    offer.isSoldOut === true ||
    offer.status === OfferStatus.SOLD_OUT ||
    (typeof offer.availableQuantity === 'number' && offer.availableQuantity <= 0);
  const live =
    (offer.status === OfferStatus.ACTIVE || offer.status === OfferStatus.SOLD_OUT) &&
    offer.isActive &&
    offer.isExpired !== true &&
    now >= new Date(offer.availableFrom) &&
    now <= new Date(offer.availableUntil);
  return noBagLeft && live;
}

/**
 * "17:00" in Tunis time, or null when the runtime's Intl cannot format it
 * (Hermes builds without full time zone data throw a RangeError).
 */
function tunisTime(date: Date): string | null {
  try {
    return date.toLocaleTimeString('en-US', {
      timeZone: TUNIS_TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return null;
  }
}

/**
 * The saving as a whole percent, or null when there is none to show: no
 * original price, a discounted price at or above it, or a saving that rounds
 * to 0%. The prices are checked first, so a pill never sits beside a struck
 * price that is not higher.
 *
 * Then the server's `discountPercentage`, the figure the offer cards announce
 * in their accessibility label and the offer schema validates. Computed only
 * when a payload lacks it, with the schema's own expression: the algebraically
 * equal `1 - discounted / original` rounds differently for some prices
 * (2.32 / 0.87 gives 63, the schema 62).
 */
export function savePercent(pricing: Offer['pricing'] | undefined): number | null {
  const original = pricing?.originalPrice ?? 0;
  const discounted = pricing?.discountedPrice ?? 0;
  if (!(original > 0) || !(discounted >= 0) || discounted >= original) return null;
  const fromServer = pricing?.discountPercentage;
  const percent =
    typeof fromServer === 'number' && Number.isFinite(fromServer)
      ? Math.round(fromServer)
      : Math.round(((original - discounted) / original) * 100);
  return percent > 0 && percent <= 100 ? percent : null;
}

interface LatLng {
  latitude: number;
  longitude: number;
}

/**
 * Kilometres from the user's chosen location to the shop, or null when either
 * end is unknown. The shop's point is GeoJSON, `[longitude, latitude]`.
 */
export function distanceKm(
  from: LatLng | null | undefined,
  shopPoint: readonly number[] | undefined,
): number | null {
  if (from == null || shopPoint?.length !== 2) return null;
  const [lng, lat] = shopPoint;
  if (!isCoordinate(lat, 90) || !isCoordinate(lng, 180)) return null;
  if (!isCoordinate(from.latitude, 90) || !isCoordinate(from.longitude, 180)) return null;
  return haversineKm({ lat: from.latitude, lng: from.longitude }, { lat, lng });
}

function isCoordinate(value: number | undefined, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;
}
