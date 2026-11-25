import type { Model, PipelineStage, Types } from 'mongoose';

import { impactFromTotals, type BagImpact } from '../../analytics/utils/bag-impact.util';
import {
  orderLineImpactStages,
  orderLineImpactTotalsStage,
  type OrderLineImpactTotals,
} from '../../analytics/utils/order-line-impact.pipeline';
import { FULFILLED_STATUSES } from '../../orders/constants/fulfilled-statuses.constant';
import type { OrderDocument } from '../../orders/schemas/order.schema';

/** No fulfilled order: every total zero. */
export const NO_CUSTOMER_IMPACT: OrderLineImpactTotals = Object.freeze({
  bags: 0,
  foodKg: 0,
  co2Kg: 0,
  waterLitres: 0,
});

/**
 * What each customer's own rescued food meant, from the stored impact of the
 * lines of their fulfilled orders (`items.impact`, `orderLineImpactStages`),
 * never bags x an average bag: one aggregation for every customer asked
 * about. A soft-deleted order counts nothing; an order at a shop deleted
 * since still counts (the food was rescued). Keyed by the customer id as a
 * hex string; a customer with no fulfilled order is absent.
 */
export async function customerImpactTotals(
  orderModel: Model<OrderDocument>,
  customerIds: readonly Types.ObjectId[],
): Promise<Map<string, OrderLineImpactTotals>> {
  if (customerIds.length === 0) {
    return new Map();
  }
  const pipeline: PipelineStage[] = [
    {
      $match: {
        customerId: { $in: [...customerIds] },
        status: { $in: [...FULFILLED_STATUSES] },
        isDeleted: { $ne: true },
      },
    },
    ...orderLineImpactStages({ customerId: '$customerId' }),
    orderLineImpactTotalsStage('$customerId'),
  ];
  const rows = await orderModel
    .aggregate<OrderLineImpactTotals & { _id: Types.ObjectId }>(pipeline)
    .exec();
  return new Map(
    rows.map(({ _id, ...totals }): [string, OrderLineImpactTotals] => [String(_id), totals]),
  );
}

/** One customer's rounded impact (`impactFromTotals`); zero with no fulfilled order. */
export async function customerImpact(
  orderModel: Model<OrderDocument>,
  customerId: Types.ObjectId,
): Promise<BagImpact> {
  const totals = await customerImpactTotals(orderModel, [customerId]);
  return impactFromTotals(totals.get(String(customerId)) ?? NO_CUSTOMER_IMPACT);
}
