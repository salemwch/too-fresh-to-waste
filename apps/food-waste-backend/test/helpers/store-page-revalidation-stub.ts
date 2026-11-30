import type { StorePageRevalidationService } from '../../src/common/services/store-page-revalidation.service';

/**
 * A `StorePageRevalidationService` that calls no website, for the specs that
 * build a service taking one but test something else. The takedown itself is
 * `store-page-takedown.integration.spec.ts` (real HTTP to a stand-in website).
 */
export function storePageRevalidationStub(): StorePageRevalidationService {
  return {
    pageChanged: jest.fn().mockResolvedValue(false),
  } as unknown as StorePageRevalidationService;
}
