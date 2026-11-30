import type { Provider } from '@nestjs/common';

import { PrizeImageCleanupService } from '../../src/voting/services/prize-image-cleanup.service';

/**
 * `PrizeImageCleanupService` for a module that builds `VotingService` but does
 * not test prize pictures: every picture is stored, nothing is deleted. The pictures themselves are
 * proven in `voting/__tests__/prize-image-upload.integration.spec.ts`.
 */
export function prizeImageCleanupStub(): Provider {
  return {
    provide: PrizeImageCleanupService,
    useValue: {
      assertStillStored: jest.fn().mockResolvedValue(undefined),
      releaseUnused: jest.fn().mockResolvedValue(undefined),
      sweep: jest.fn(),
    },
  };
}
