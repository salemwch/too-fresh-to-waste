import { haversineMeters, type LatLng } from '../../common/utils/geo.util';

import type { GeoPoint } from '../schemas/geo-point';

/**
 * Positions on a delivery, in the one shape the API answers with (`{ lat, lng }`)
 * and the one shape MongoDB stores (GeoJSON `[lng, lat]`). Every conversion goes
 * through here, so the two orders of the pair cannot be swapped at one call site.
 */

/** `Number.isFinite` does not coerce: a string, null or NaN is not a coordinate. */
const isLatLng = (lat: unknown, lng: unknown): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  Math.abs(lat as number) <= 90 &&
  Math.abs(lng as number) <= 180;

export function toGeoPoint(point: LatLng): GeoPoint {
  return { type: 'Point', coordinates: [point.lng, point.lat] };
}

/** A stored GeoJSON point as `{ lat, lng }`; null when absent or malformed. */
export function fromGeoPoint(point: { coordinates?: unknown } | null | undefined): LatLng | null {
  const coordinates = point?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length !== 2) {
    return null;
  }
  const [lng, lat] = coordinates as unknown[];
  return isLatLng(lat, lng) ? { lat: lat as number, lng: lng as number } : null;
}

/** The fields of an order the two delivery points are read from. */
export interface OrderPoints {
  deliveryAddress?: { coordinates?: { lat?: unknown; lng?: unknown } | null } | null;
  establishmentAddress?: { coordinates?: { coordinates?: unknown } | null } | null;
}

/** The customer's checkout pin, `order.deliveryAddress.coordinates` (`{ lat, lng }`). */
export function customerPinOf(order: OrderPoints): LatLng | null {
  const pin = order.deliveryAddress?.coordinates;
  return pin && isLatLng(pin.lat, pin.lng)
    ? { lat: pin.lat as number, lng: pin.lng as number }
    : null;
}

/** The store, `order.establishmentAddress.coordinates` (GeoJSON `[lng, lat]`). */
export function storePointOf(order: OrderPoints): LatLng | null {
  return fromGeoPoint(order.establishmentAddress?.coordinates);
}

/** Whole metres between two points; null when either is unknown (never 0 for "unknown"). */
export function distanceMeters(from: LatLng | null, to: LatLng | null): number | null {
  if (!from || !to) {
    return null;
  }
  return Math.round(haversineMeters(from, to));
}
