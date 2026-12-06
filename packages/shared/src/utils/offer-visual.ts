/**
 * What an offer shows where its photo goes (DESIGN.md §13.18, owner
 * 2026-12-06): the offer's own photo, else its shop's own photo, else the
 * automatic cover the app draws from the shop's type and name. Decided here
 * once for web and mobile, so no client orders the fallbacks its own way.
 *
 * Nothing is stored: the cover is never written into the offer's `images`.
 */

import { EstablishmentType } from '../enums/establishment.enum';

/** The offer fields this reads: a card's `image` (first photo) or a document's `images`. */
export interface OfferVisualSource {
  image?: string | null | undefined;
  images?: readonly unknown[] | null | undefined;
}

/**
 * The shop fields this reads: a card's `image` (first photo) or a document's
 * `images`, plus `name` and `type`. A bare id (an unpopulated reference) or
 * nothing reads as a shop with no photo, no name and the `other` type.
 */
export interface OfferVisualEstablishment {
  name?: string | null | undefined;
  type?: string | null | undefined;
  image?: string | null | undefined;
  images?: readonly unknown[] | null | undefined;
}

export type OfferVisual =
  { kind: 'photo'; url: string } | { kind: 'cover'; type: EstablishmentType; name: string };

const KNOWN_TYPES: ReadonlySet<string> = new Set(Object.values(EstablishmentType));

/** A URL worth asking for: a string with something in it. */
function usableUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * The first entry of an `images` field when it is a usable URL. First only, as
 * the API's card does (`$arrayElemAt: ['$images', 0]`): a later photo is not
 * promoted over an empty first one.
 */
export function firstImageOf(images: unknown): string | undefined {
  return Array.isArray(images) ? usableUrl(images[0]) : undefined;
}

/** A stored type as the enum, or `other` for anything this build does not know. */
export function toEstablishmentType(value: unknown): EstablishmentType {
  return typeof value === 'string' && KNOWN_TYPES.has(value)
    ? (value as EstablishmentType) // Safe: membership in the enum's own values was just checked.
    : EstablishmentType.OTHER;
}

function photoOf(source: OfferVisualSource | OfferVisualEstablishment): string | undefined {
  return usableUrl(source.image) ?? firstImageOf(source.images);
}

/**
 * @param offer the offer (card or document); nothing reads as an offer with no photo.
 * @param establishment its shop, populated or not.
 * @param failedUrls photos that already failed to load on this screen: each is
 *   skipped, so a broken offer photo falls to the shop's, and a broken shop
 *   photo to the cover.
 */
export function offerVisual(
  offer: OfferVisualSource | null | undefined,
  establishment: OfferVisualEstablishment | string | null | undefined,
  failedUrls: readonly string[] = [],
): OfferVisual {
  const shop = typeof establishment === 'object' && establishment !== null ? establishment : null;
  const candidates = [offer ? photoOf(offer) : undefined, shop ? photoOf(shop) : undefined];
  for (const url of candidates) {
    if (url !== undefined && !failedUrls.includes(url)) return { kind: 'photo', url };
  }
  return {
    kind: 'cover',
    type: toEstablishmentType(shop?.type),
    name: typeof shop?.name === 'string' ? shop.name.trim() : '',
  };
}
