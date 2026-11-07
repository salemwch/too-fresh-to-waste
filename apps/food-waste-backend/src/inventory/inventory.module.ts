import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';

import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { InventoryItem, InventoryItemSchema } from './schemas/inventory-item.schema';

@Module({
  imports: [
    // InventoryService injects CronLockService from CommonModule, which is not
    // @Global — without this import Nest cannot resolve it.
    CommonModule,
    MongooseModule.forFeature([
      { name: InventoryItem.name, schema: InventoryItemSchema },
      // Whose stock a caller runs is decided by the establishments they own.
      { name: Establishment.name, schema: EstablishmentSchema },
      // An item's offer, and a confirmed sale's order, must be of its establishment.
      { name: Offer.name, schema: OfferSchema },
      { name: Order.name, schema: OrderSchema },
    ]),
  ],
  controllers: [InventoryController],
  providers: [InventoryService],
  exports: [InventoryService, MongooseModule],
})
export class InventoryModule {}
