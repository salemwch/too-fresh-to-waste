import type { DefaultBagListingService } from '../../src/availability/default-bag-listing.service';

/**
 * A `DefaultBagListingService` that writes nothing, for the specs that build
 * a service activating shops but test something else. The default bag itself
 * is `default-bag-listing.integration.spec.ts` (real MongoDB, every path).
 */
export function defaultBagListingStub(): DefaultBagListingService {
  return {
    ensureDefaultBagListing: jest.fn().mockResolvedValue(null),
    ensureDefaultBagListingSafely: jest.fn().mockResolvedValue(undefined),
  } as unknown as DefaultBagListingService;
}
