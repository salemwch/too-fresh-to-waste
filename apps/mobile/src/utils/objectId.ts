/** A MongoDB ObjectId as the API sends it: 24 hex digits, nothing before or after. */
const OBJECT_ID = /^[a-f\d]{24}$/iu;

/** True only for a string that is exactly an ObjectId (safe to put in a route or a URL path). */
export function isObjectId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID.test(value);
}
