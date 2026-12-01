import { Module } from '@nestjs/common';

import { EstablishmentsModule } from '../establishments/establishments.module';
import { OffersModule } from '../offers/offers.module';
import { ShopPauseController } from './shop-pause.controller';
import { ShopPauseService } from './shop-pause.service';

/**
 * What a shop puts on sale and when (`.claude/work/merchant-daily-availability.md`):
 * today, the shop's own pause. Its own module because it moves the shop and
 * its offers together, and the offers module already depends on the
 * establishments module.
 */
@Module({
  imports: [EstablishmentsModule, OffersModule],
  controllers: [ShopPauseController],
  providers: [ShopPauseService],
})
export class AvailabilityModule {}
