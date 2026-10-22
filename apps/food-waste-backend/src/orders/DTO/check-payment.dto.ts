import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

import type { PaymentReturnOutcome } from '../../payments/services/unpaid-order.service';

const PAYMENT_RETURN_OUTCOMES: readonly PaymentReturnOutcome[] = ['failed'];

/** Body of POST /orders/:id/payment/check. */
export class CheckPaymentDto {
  @ApiPropertyOptional({
    enum: PAYMENT_RETURN_OUTCOMES,
    description:
      'Set when Konnect sent the customer back on its fail page: if Konnect confirms the payment is not completed, the order is closed and its food goes back on sale. Omit it to only check.',
  })
  @IsOptional()
  @IsIn(PAYMENT_RETURN_OUTCOMES)
  outcome?: PaymentReturnOutcome;
}
