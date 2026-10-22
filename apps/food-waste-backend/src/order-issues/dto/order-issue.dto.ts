import { ORDER_ISSUE_DESCRIPTION_MAX, OrderIssueReason, OrderIssueStatus } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * The text fields of `POST /orders/:orderId/issues` (multipart/form-data; the
 * photo is the `photo` file part). Rules that depend on the reason - text
 * required for OTHER, photo required for the food reasons - are checked by
 * OrderIssuesService with the shared functions, not here.
 */
export class CreateOrderIssueDto {
  @ApiProperty({ enum: OrderIssueReason, description: 'What went wrong' })
  @IsEnum(OrderIssueReason)
  reason!: OrderIssueReason;

  @ApiPropertyOptional({
    type: String,
    maxLength: ORDER_ISSUE_DESCRIPTION_MAX,
    description: 'Free text. At least 10 characters when the reason is "other".',
  })
  @IsOptional()
  @IsString()
  @MaxLength(ORDER_ISSUE_DESCRIPTION_MAX)
  description?: string | undefined;
}

/** A report as its author sees it. No photo link, no support fields. */
export class OrderIssueResponseDto {
  @ApiProperty({ description: 'Report id' })
  id!: string;

  @ApiProperty({ enum: OrderIssueReason })
  reason!: OrderIssueReason;

  @ApiProperty({ enum: OrderIssueStatus })
  status!: OrderIssueStatus;

  @ApiProperty({ description: 'ISO 8601 date-time' })
  createdAt!: string;
}
