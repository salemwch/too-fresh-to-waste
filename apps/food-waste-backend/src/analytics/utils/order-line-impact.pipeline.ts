import type { PipelineStage } from 'mongoose';

import { itemImpactOf } from './item-impact.util';

/**
 * How a line with no `items.impact` is counted: an offer with no weight, type
 * or category. Derived from the one calculation so it cannot drift from it.
 * Expected only on lines the previous version wrote during a deploy or a
 * rollback, after the backfill ran.
 */
export const LINE_WITHOUT_IMPACT = itemImpactOf({});

/** One order line after `orderLineImpactStages`. */
export interface OrderLineImpact {
  /** The order the line belongs to. */
  orderId: unknown;
  /** Bags on the line (`items.quantity`). */
  bags: number;
  /** True when the line has no stored impact and counts as `LINE_WITHOUT_IMPACT`. */
  noImpact: boolean;
  /** Food on the line, kg: kgPerUnit x quantity x multiplier. */
  foodKg: number;
  /** CO2 avoided, kg: foodKg x the line's carbonPerKg. */
  co2Kg: number;
  /** Water footprint avoided, litres: foodKg x the line's waterPerKg. */
  waterLitres: number;
}

/**
 * The ONE per-line impact expression, for every figure built from order lines
 * (platform analytics, the merchant sustainability page, the public profile).
 *
 * Each line is counted from the impact fixed when the order was placed
 * (`items.impact`, `itemImpactOf`): never re-read from the live offer, so
 * editing an offer does not restate a past order. Put it after the stage that
 * selects the orders; it emits one document per line shaped as
 * `OrderLineImpact`.
 */
export function orderLineImpactStages(): PipelineStage[] {
  return [
    { $unwind: '$items' },
    {
      $project: {
        orderId: '$_id',
        bags: '$items.quantity',
        noImpact: { $eq: [{ $ifNull: ['$items.impact', null] }, null] },
        foodKg: {
          $multiply: [
            { $ifNull: ['$items.impact.kgPerUnit', LINE_WITHOUT_IMPACT.kgPerUnit] },
            '$items.quantity',
            { $ifNull: ['$items.impact.multiplier', LINE_WITHOUT_IMPACT.multiplier] },
          ],
        },
        carbonPerKg: { $ifNull: ['$items.impact.carbonPerKg', LINE_WITHOUT_IMPACT.carbonPerKg] },
        waterPerKg: { $ifNull: ['$items.impact.waterPerKg', LINE_WITHOUT_IMPACT.waterPerKg] },
      },
    },
    {
      $project: {
        orderId: 1,
        bags: 1,
        noImpact: 1,
        foodKg: 1,
        co2Kg: { $multiply: ['$foodKg', '$carbonPerKg'] },
        waterLitres: { $multiply: ['$foodKg', '$waterPerKg'] },
      },
    },
  ];
}
