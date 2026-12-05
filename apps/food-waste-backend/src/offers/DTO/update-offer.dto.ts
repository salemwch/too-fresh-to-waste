import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsOptional, IsEnum } from 'class-validator';

import type { UpdateOfferInput } from '@foodwaste/shared';

import { OfferStatus } from '../schemas/offer.schema';

import { CreateOfferDto } from './create-offer.dto';

/**
 * An offer stays in the establishment it was created in: `establishmentId` is
 * not an update field, so the validation pipe refuses it (400). `update()`
 * spreads this DTO into the write, and with the field a location manager
 * moved an offer into the owner's other point, and a merchant into any shop.
 */
export class UpdateOfferDto
  extends PartialType(OmitType(CreateOfferDto, ['establishmentId'] as const))
  implements UpdateOfferInput
{
  @ApiPropertyOptional({ enum: OfferStatus })
  @IsOptional()
  @IsEnum(OfferStatus)
  status?: OfferStatus | undefined;
}
