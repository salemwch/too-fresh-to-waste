/**
 * The bounds of a proximity search, in one place for the body DTO
 * (`ProximitySearchDto`) and the query-string routes (`quick-search`,
 * `nearby-establishments`), so a radius or a page size refused in one is
 * refused in the other.
 */

/** Search radius, in metres: `$geoNear`'s `maxDistance`. */
export const SEARCH_RADIUS_METERS = Object.freeze({ min: 100, max: 50_000 } as const);

/** Results per search: the `$limit` after `$geoNear`. */
export const SEARCH_RESULT_LIMIT = Object.freeze({ min: 1, max: 100 } as const);
