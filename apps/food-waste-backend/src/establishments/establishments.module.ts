import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DefaultBagListingModule } from '../availability/default-bag-listing.module';
import { CommonModule } from '../common/common.module';

import { EstablishmentsController } from './establishments.controller';
import { EstablishmentsService } from './establishments.service';
import { Establishment, EstablishmentSchema } from './schemas/establishment.schema';

@Module({
  imports: [
    CommonModule,
    DefaultBagListingModule, // The default Surprise Bag at an admin's PATCH to ACTIVE
    MongooseModule.forFeature([{ name: Establishment.name, schema: EstablishmentSchema }]),
  ],
  controllers: [EstablishmentsController],
  providers: [EstablishmentsService],
  exports: [EstablishmentsService, MongooseModule],
})
export class EstablishmentsModule {}
