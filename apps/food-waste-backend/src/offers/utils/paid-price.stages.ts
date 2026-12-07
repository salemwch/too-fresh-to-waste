import { ENDED_ORDER_STATUSES } from '@foodwaste/shared';

import type { PipelineStage } from 'mongoose';

/**
 * Stages that add `paidPrice` to each offer of an aggregation: what one bag
 * actually cost its buyers (`.claude/work/dynamic-pricing.md`, owner
 * 2026-12-06). An offer with dynamic pricing changes price during its day,
 * so its stored `pricing.discountedPrice` is only the last level: its
 * `paidPrice` is the quantity-weighted average of what its orders paid
 * (`items.totalPrice / items.quantity`), or its current price while nothing
 * is sold. Every other offer's price never moves, so its `paidPrice` is its
 * price, and its orders are not read: its lookup key is null, which no order
 * has (`establishmentId` is required).
 *
 * The lookup reads only the orders of the offer's shop placed within its
 * window (`establishmentId, createdAt`), so a stats query stays one round
 * trip.
 */
export function paidPriceStages(): PipelineStage.FacetPipelineStage[] {
  return [
    {
      $addFields: {
        _paidLookupShop: {
          $cond: [
            { $eq: [{ $type: '$dynamicPricing.startPrice' }, 'missing'] },
            null,
            '$establishmentId',
          ],
        },
      },
    },
    {
      $lookup: {
        from: 'orders',
        localField: '_paidLookupShop',
        foreignField: 'establishmentId',
        let: { offerId: '$_id', from: '$availableFrom', until: '$availableUntil' },
        pipeline: [
          {
            $match: {
              // Paid: fulfilled or still on its way; an ended order paid nothing.
              status: { $nin: ENDED_ORDER_STATUSES },
              $expr: {
                $and: [{ $gte: ['$createdAt', '$$from'] }, { $lte: ['$createdAt', '$$until'] }],
              },
            },
          },
          { $unwind: '$items' },
          { $match: { $expr: { $eq: ['$items.offerId', '$$offerId'] } } },
          {
            $group: {
              _id: null,
              quantity: { $sum: '$items.quantity' },
              paid: { $sum: '$items.totalPrice' },
            },
          },
        ],
        as: '_paidOrders',
      },
    },
    {
      $addFields: {
        paidPrice: {
          $let: {
            vars: { sold: { $first: '$_paidOrders' } },
            in: {
              $cond: [
                { $gt: [{ $ifNull: ['$$sold.quantity', 0] }, 0] },
                { $divide: ['$$sold.paid', '$$sold.quantity'] },
                '$pricing.discountedPrice',
              ],
            },
          },
        },
      },
    },
    {
      $addFields: {
        // The discount that price gave, in percent: the stored one for a price that never moved.
        paidDiscountPercent: {
          $cond: [
            { $eq: ['$paidPrice', '$pricing.discountedPrice'] },
            '$pricing.discountPercentage',
            {
              $multiply: [
                {
                  $divide: [
                    { $subtract: ['$pricing.originalPrice', '$paidPrice'] },
                    '$pricing.originalPrice',
                  ],
                },
                100,
              ],
            },
          ],
        },
      },
    },
    { $project: { _paidLookupShop: 0, _paidOrders: 0 } },
  ];
}
