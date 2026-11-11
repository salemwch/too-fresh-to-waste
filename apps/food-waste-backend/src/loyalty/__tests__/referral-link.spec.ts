/**
 * GET /loyalty/referral-link builds the link on the product's website
 * address, read from its one home (PRODUCT_WEBSITE_URL), never a copy: the
 * address is replaced here, and the link must follow it.
 */
import { LoyaltyController } from '../loyalty.controller';

import type { LoyaltyService } from '../loyalty.service';
import type { GamificationService } from '../services/gamification.service';
import type { HeroWallService } from '../services/hero-wall.service';
import type { PrizeClaimService } from '../services/prize-claim.service';
import type { SeasonProgressService } from '../../voting/services/season-progress.service';

jest.mock('../../common/constants/product.constant', () => ({
  ...jest.requireActual<object>('../../common/constants/product.constant'),
  PRODUCT_WEBSITE_URL: 'https://site.example.test',
}));

describe('GET /loyalty/referral-link', () => {
  it('links to /r/<code> on the product website address', async () => {
    const getReferralCode = jest.fn().mockResolvedValue('AMEL-7Q2K');
    const controller = new LoyaltyController(
      {} as LoyaltyService,
      { getReferralCode } as unknown as GamificationService,
      {} as PrizeClaimService,
      {} as HeroWallService,
      {} as SeasonProgressService,
    );

    const reply = await controller.getReferralLink('user-1');

    expect(getReferralCode).toHaveBeenCalledWith('user-1');
    expect(reply.data).toEqual({
      referralCode: 'AMEL-7Q2K',
      referralLink: 'https://site.example.test/r/AMEL-7Q2K',
    });
  });
});
