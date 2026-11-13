import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { DonationsModule } from '../donations/donations.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { MerchantSalesModule } from '../merchant-sales/merchant-sales.module';
import { SustainabilityModule } from '../sustainability/sustainability.module';
import { MerchantWinsController } from './merchant-wins.controller';
import { MerchantWinsService } from './merchant-wins.service';

/**
 * The merchant "My wins" page: composes the earnings, sustainability and
 * fund calculations, owns none of them. `DonationsModule` exports the
 * `UserDonation` model with `DonationsService`.
 */
@Module({
  imports: [
    CommonModule,
    DonationsModule,
    MerchantSalesModule,
    SustainabilityModule,
    MongooseModule.forFeature([{ name: Establishment.name, schema: EstablishmentSchema }]),
  ],
  controllers: [MerchantWinsController],
  providers: [MerchantWinsService],
})
export class MerchantWinsModule {}
