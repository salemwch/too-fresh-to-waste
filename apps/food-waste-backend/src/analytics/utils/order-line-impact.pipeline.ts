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
 * `OrderLineImpact`, plus the order fields named in `carry` (output name to
 * the order's field path, e.g. `{ customerId: '$customerId' }`).
 */
/**
 * A stored impact field as a number: the field when it is one, `fallback`
 * when it is missing or null (a line with no stored impact), and 0 when it
 * holds anything else (text, an array, a boolean). A corrupt line then counts
 * nothing instead of failing `$multiply`, which would fail the whole
 * aggregation and, in the admin `$facet`, the money figures with it.
 */
function storedNumber(path: string, fallback: number): Record<string, unknown> {
  return {
    $cond: [
      { $isNumber: path },
      path,
      { $cond: [{ $eq: [{ $ifNull: [path, null] }, null] }, fallback, 0] },
    ],
  };
}

export function orderLineImpactStages(
  carry: Record<string, string> = {},
): PipelineStage.FacetPipelineStage[] {
  const kept = Object.fromEntries(Object.keys(carry).map(name => [name, 1]));
  return [
    { $unwind: '$items' },
    {
      $project: {
        ...carry,
        orderId: '$_id',
        bags: '$items.quantity',
        noImpact: { $eq: [{ $ifNull: ['$items.impact', null] }, null] },
        foodKg: {
          $multiply: [
            storedNumber('$items.impact.kgPerUnit', LINE_WITHOUT_IMPACT.kgPerUnit),
            '$items.quantity',
            storedNumber('$items.impact.multiplier', LINE_WITHOUT_IMPACT.multiplier),
          ],
        },
        carbonPerKg: storedNumber('$items.impact.carbonPerKg', LINE_WITHOUT_IMPACT.carbonPerKg),
        waterPerKg: storedNumber('$items.impact.waterPerKg', LINE_WITHOUT_IMPACT.waterPerKg),
      },
    },
    {
      $project: {
        ...kept,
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

/** Totals of `orderLineImpactStages` lines, per group: what `impactFromTotals` reads. */
export interface OrderLineImpactTotals {
  bags: number;
  foodKg: number;
  co2Kg: number;
  waterLitres: number;
}

/**
 * Sums the lines of `orderLineImpactStages` into `OrderLineImpactTotals`, one
 * document per `groupBy` value (`null`: one for every line). The one totals
 * stage for every surface that counts real orders, so none sums a field the
 * others do not.
 */
export function orderLineImpactTotalsStage(groupBy: string | null = null): PipelineStage.Group {
  return {
    $group: {
      _id: groupBy,
      bags: { $sum: '$bags' satisfies `$${keyof OrderLineImpact}` },
      foodKg: { $sum: '$foodKg' satisfies `$${keyof OrderLineImpact}` },
      co2Kg: { $sum: '$co2Kg' satisfies `$${keyof OrderLineImpact}` },
      waterLitres: { $sum: '$waterLitres' satisfies `$${keyof OrderLineImpact}` },
    },
  };
}
