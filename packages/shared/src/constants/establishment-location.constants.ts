/**
 * Where a merchant sign-up's business location came from.
 *
 * - `google_places`: picked in Google Places; the sign-up carries its
 *   `googlePlaceId`, and a place an approved establishment holds is refused.
 * - `manual`: a business Google Maps does not list, entered by hand (name,
 *   street, city, map pin, type). It has no place id, so duplicates are left
 *   to the admin review, which shows it as added by hand.
 *
 * A sign-up that names none is read as `google_places` (a client from before
 * the field existed keeps working).
 */
export const ESTABLISHMENT_LOCATION_SOURCES = Object.freeze(['google_places', 'manual'] as const);

export type EstablishmentLocationSource = (typeof ESTABLISHMENT_LOCATION_SOURCES)[number];

export const DEFAULT_ESTABLISHMENT_LOCATION_SOURCE: EstablishmentLocationSource = 'google_places';

/**
 * A rectangle around Tunisia, islands included (Galite in the north, Djerba
 * and El Bibane in the south-east, the Saharan border at about 30.2 N). A
 * point outside it is not in Tunisia; one inside it may still be in a
 * neighbouring country near the border, which the admin review catches.
 * The server refuses a hand-placed pin outside it, and the clients use the
 * same box to keep the pin inside before sending.
 */
export const TUNISIA_BOUNDING_BOX = Object.freeze({
  minLatitude: 30.2,
  maxLatitude: 37.6,
  minLongitude: 7.5,
  maxLongitude: 11.7,
});

/** Whether a point (WGS84 degrees) lies inside `TUNISIA_BOUNDING_BOX`, edges included. */
export function isInsideTunisia(latitude: number, longitude: number): boolean {
  const box = TUNISIA_BOUNDING_BOX;
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= box.minLatitude &&
    latitude <= box.maxLatitude &&
    longitude >= box.minLongitude &&
    longitude <= box.maxLongitude
  );
}

/** The codes a hand-placed business location is refused with, mapped by the sign-up page. */
export const ESTABLISHMENT_LOCATION_ERROR_CODES = Object.freeze([
  'LOCATION_OUTSIDE_TUNISIA',
] as const);

export type EstablishmentLocationErrorCode = (typeof ESTABLISHMENT_LOCATION_ERROR_CODES)[number];
