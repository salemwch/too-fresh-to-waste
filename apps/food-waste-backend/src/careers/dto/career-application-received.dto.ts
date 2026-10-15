import { ApiProperty } from '@nestjs/swagger';

/**
 * The response to an application. The same body whether it was stored or
 * caught by the honeypot, so it tells a bot nothing.
 */
export class CareerApplicationReceivedDto {
  @ApiProperty({ example: true, enum: [true] })
  received!: true;
}
