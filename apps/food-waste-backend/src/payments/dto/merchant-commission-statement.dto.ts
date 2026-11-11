import { ApiProperty } from '@nestjs/swagger';

/**
 * `GET /payments/my-commission` and `/payments/my-commission/:establishmentId`:
 * the merchant's (or a location manager's) commission statement
 * (`MerchantCommissionService`). Documented so the web card reads generated
 * types; every key is always present.
 */

export class EstablishmentCommissionDueDto {
  @ApiProperty({ type: String })
  establishmentId!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: Number, description: 'Its outstanding balance, TND. Never 0 here.' })
  amount!: number;
}

export class RecentCommissionSettlementDto {
  @ApiProperty({ type: String, nullable: true })
  orderId!: string | null;

  @ApiProperty({ type: Number, description: 'Commission collected from this order, TND.' })
  amount!: number;

  @ApiProperty({ type: Number, nullable: true, description: 'What the order paid the store.' })
  merchantAmount!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  orderSubtotal!: number | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export class MerchantCommissionStatementDto {
  @ApiProperty({
    type: Number,
    description:
      'What the merchant owes, net over every establishment in scope: a location in credit ' +
      '(negative) lowers it. Not always collecting + waiting (see commissionWaiting).',
  })
  commissionDue!: number;

  @ApiProperty({
    type: Number,
    description:
      'The part of the balance an open collection round is taking from the next eligible ' +
      'orders now; 0 when no round is open. Never more than a location owes.',
  })
  commissionCollecting!: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description:
      'Owed outside the open round, collected by the next one: per location ' +
      'max(due, 0) - collecting, summed. Never negative; a credit is not "waiting".',
  })
  commissionWaiting!: number;

  @ApiProperty({ type: Number, description: 'The balance at which a collection round opens, TND.' })
  settlementThreshold!: number;

  @ApiProperty({
    type: Boolean,
    description:
      'Whether collection in rounds is in force now (the commission model is active). ' +
      'False: hide the round rule.',
  })
  roundsActive!: boolean;

  @ApiProperty({
    type: () => EstablishmentCommissionDueDto,
    isArray: true,
    description: 'The balance per establishment, largest first, zero balances omitted.',
  })
  dueByEstablishment!: EstablishmentCommissionDueDto[];

  @ApiProperty({ type: Number, description: 'Food sales in the period.' })
  sales!: number;

  @ApiProperty({ type: Number, description: 'Commission charged on those sales.' })
  commission!: number;

  @ApiProperty({ type: Number, description: 'Sales minus commission.' })
  received!: number;

  @ApiProperty({ type: Number, description: 'The headline commission rate (0.19).' })
  rate!: number;

  @ApiProperty({ type: Number, description: 'Orders in the period that paid the full price.' })
  fullPriceOrders!: number;

  @ApiProperty({
    type: Number,
    description: 'Orders in the period that settled part of the balance.',
  })
  settledOrders!: number;

  @ApiProperty({ type: String, example: 'TND' })
  currency!: string;

  @ApiProperty({
    type: () => RecentCommissionSettlementDto,
    isArray: true,
    description: 'The latest settlements in the period, newest first, at most 10.',
  })
  recentSettlements!: RecentCommissionSettlementDto[];
}
