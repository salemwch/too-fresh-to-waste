/**
 * The range of a WGS 84 coordinate, in degrees: one place for every DTO that
 * takes a point and every query reader (`QueryNumber`) that takes one.
 */

/** Latitude, south to north. */
export const LATITUDE = Object.freeze({ min: -90, max: 90 } as const);

/** Longitude, west to east. */
export const LONGITUDE = Object.freeze({ min: -180, max: 180 } as const);
