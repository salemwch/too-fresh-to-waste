const OBJECT_ID = /^[a-f\d]{24}$/i;

/**
 * A MongoDB ObjectId as the API sends it: 24 hex characters. The routes that
 * take an id answer 400 on anything else, so a value that is not one is never
 * put in a request or a link.
 */
export function isObjectIdString(value: string): boolean {
  return OBJECT_ID.test(value);
}
