/**
 * The cache key of one establishment as `EstablishmentsService.findByIdWithOwner`
 * looks it up (owner populated), which `GET /establishments/:id` serves from.
 *
 * Every write that changes what that read shows deletes this key, after its
 * last write, wherever the write lives: the cache keeps a copy for 30 minutes
 * otherwise, so an approval or a suspension would not show. Today that is
 * status, activity (`isActive`), verification, subscription and trial state,
 * legal documents, the fields on the public card, and the reactivation
 * schedule: `EstablishmentsService` (update, remove, document
 * upload / verify / delete), the admin `EstablishmentManagementService`,
 * `TrialExpiryTask` and `SubscriptionService`.
 *
 * Not cleared, on purpose: running counters (rating, review and order counts),
 * `commissionDue` (written inside each order's settlement transaction) and
 * notification markers such as `trialExpiringNotifiedAt`. Up to 30 minutes
 * stale there is acceptable; money is read from the commission ledger.
 */
export function establishmentDetailCacheKey(establishmentId: string): string {
  return `estab:owner:${establishmentId}`;
}

/**
 * The cache key of the sign-up check "is this Google place already claimed"
 * (`EstablishmentsService.isGooglePlaceRegistered`: an ACTIVE, verified,
 * undeleted establishment holds it). Every write that changes one of those
 * deletes it, so an approval claims the place at once and a suspension,
 * rejection or deletion frees it.
 */
export function establishmentPlaceCacheKey(googlePlaceId: string): string {
  return `estab:place:${googlePlaceId}`;
}

/**
 * The cache key of a store's public page (`GET /public/merchants/:slug`),
 * by slug only: the page is the same for every viewer. An admin status change
 * and a store deletion delete it, so a store stopped for cause leaves at once;
 * a lapsed trial leaves it to its 5-minute TTL (the page stays, without offers).
 */
export function publicMerchantCacheKey(slug: string): string {
  return `public-merchant:v1:${slug}`;
}

/**
 * The cache key of the list of public page addresses (`GET /public/merchants`,
 * read by the website's sitemap). Deleted with a store's own keys
 * (`storeCacheKeysOf`) whenever the store has a public address, so the
 * sitemap the website rebuilds on a takedown no longer lists a hidden store.
 */
export function publicMerchantListCacheKey(): string {
  return 'public-merchant:list:v1';
}

/**
 * Every cached read of one store, for the writes that change what all of them
 * show (status, deletion): its detail, its Google place claim, its public page
 * and the address list that names it.
 */
export function storeCacheKeysOf(store: {
  id: string;
  googlePlaceId?: string | null | undefined;
  publicSlug?: string | null | undefined;
}): string[] {
  return [
    establishmentDetailCacheKey(store.id),
    ...(store.googlePlaceId ? [establishmentPlaceCacheKey(store.googlePlaceId)] : []),
    ...(store.publicSlug
      ? [publicMerchantCacheKey(store.publicSlug), publicMerchantListCacheKey()]
      : []),
  ];
}
