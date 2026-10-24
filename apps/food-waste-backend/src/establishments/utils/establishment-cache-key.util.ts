/**
 * The cache key of one establishment as `EstablishmentsService.findByIdWithOwner`
 * looks it up (owner populated), which `GET /establishments/:id` serves from.
 *
 * Every write that changes what that read shows (status, owner, verification,
 * the fields on the public card) deletes this key, wherever the write lives:
 * the cache keeps a copy for 30 minutes otherwise, so an approval or a
 * suspension would not show.
 */
export function establishmentDetailCacheKey(establishmentId: string): string {
  return `estab:owner:${establishmentId}`;
}
