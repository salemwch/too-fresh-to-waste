import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Min } from 'class-validator';

/**
 * The admin's restart names the round the admin was looking at, so that two
 * admins restarting together restart it once: the later one answers 409.
 */
export class ResetDonationPoolDto {
  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    example: 3,
    description:
      'The round (`season`) of the pool the admin saw. Omitted when no pool was shown. The restart answers 409 CONFLICT when the pool shown now is another round.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  season?: number;
}
