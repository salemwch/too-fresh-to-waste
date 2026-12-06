import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  Establishment,
  type EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import { ownerTradesExpr, type ShopHoldSync } from '../establishments/utils/owner-hold.util';
import { OffersService } from '../offers/offers.service';
import { Offer, OfferStatus, type OfferDocument } from '../offers/schemas/offer.schema';
import { User, type UserDocument } from '../users/schemas/user.schema';

/** What one catch-up run did, for the log. */
export interface OwnerHoldSweepSummary {
  held: number;
  released: number;
  /** Held shops found with an offer on sale again, paused with the hold. */
  kept: number;
  failed: number;
}

/** A sync that threw (logged); the next catch-up tries the shop again. */
const FAILED = 'failed' as const;

/** A shop whose hold does not match its owner's account, as the sweep finds it. */
interface DivergentShop {
  _id: Types.ObjectId;
}

/**
 * A shop whose owner's account is not ACTIVE stops taking new orders (owner,
 * 2026-12-05, option B of `.claude/work/owner-status-stops-shop.md`): to its
 * customers it is a stopped store, while every order already placed runs its
 * course (nothing is cancelled or refunded, its active managers serve them).
 *
 * - Order creation reads the owner itself, in its transaction
 *   (`OrdersService.create`, `ownerLetsShopTrade`), so no order is taken
 *   whatever has been written yet.
 * - The hold (`Establishment.ownerHold`) takes the shop's offers on sale off
 *   the customer lists: each becomes PAUSED with scope `owner`. While it
 *   lasts nothing goes on sale (the publish gate and the sale claim, which
 *   read the owner too) and the shop's own Resume is refused.
 * - Lifted when the owner is ACTIVE again: only what the hold took and is
 *   still in its window goes back on sale, as its stock says.
 *
 * One shop's sync is `OffersService.syncOwnerHold` (one transaction, so the
 * later status wins). It runs for every shop of an owner whenever anything
 * writes the owner's status (`OwnerHoldListener`, `user.status_written`),
 * and every 10 minutes for any shop whose hold does not match its owner
 * (`reconcile`): a lost event, or an offer that went on sale in a held shop,
 * converge there.
 */
@Injectable()
export class OwnerHoldService {
  private readonly logger = new Logger(OwnerHoldService.name);

  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly offersService: OffersService,
  ) {}

  /**
   * Brings every shop of one owner in line with the owner's account, each
   * on its own: one failing does not stop the others, and the catch-up
   * (`reconcile`) finishes it.
   */
  async syncOwner(ownerId: string): Promise<ShopHoldSync[]> {
    if (!Types.ObjectId.isValid(ownerId)) {
      return [];
    }
    // A closed shop is never found (the Establishment model's find hook).
    const shops = await this.establishmentModel
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    const synced: ShopHoldSync[] = [];
    for (const { _id } of shops) {
      const done = await this.syncShopSafely(_id);
      if (done !== null && done !== FAILED) {
        synced.push(done);
      }
    }
    return synced;
  }

  /** One shop brought in line with its owner's account (`OffersService.syncOwnerHold`). */
  async syncShop(id: Types.ObjectId): Promise<ShopHoldSync | null> {
    const synced = await this.offersService.syncOwnerHold(id);
    return synced;
  }

  /**
   * The catch-up, every 10 minutes (`OwnerHoldSweepTask`): every shop whose
   * hold does not match its owner's account (held with an owner that lets
   * it trade, or not held without one), and every held shop with an offer on
   * sale in its window, is synced. A shop already in line is not written; a
   * held shop whose only live offer is past its window is left to the expiry
   * job, not synced again on every run.
   */
  async reconcile(now: Date = new Date()): Promise<OwnerHoldSweepSummary> {
    const summary: OwnerHoldSweepSummary = { held: 0, released: 0, kept: 0, failed: 0 };
    const divergent = await this.establishmentModel
      .aggregate<DivergentShop>([
        {
          $lookup: {
            from: this.userModel.collection.name,
            localField: 'ownerId',
            foreignField: '_id',
            pipeline: [{ $project: { status: 1, deletedAt: 1 } }],
            as: 'owner',
          },
        },
        {
          $match: {
            $expr: {
              // Held, with an owner that lets it trade; or not held, without
              // one (`ownerTradesExpr`: the rule `ownerLetsShopTrade` reads).
              $eq: [{ $eq: [{ $type: '$ownerHold' }, 'object'] }, ownerTradesExpr('owner')],
            },
          },
        },
        { $project: { _id: 1 } },
      ])
      .exec();
    const held = await this.establishmentModel
      .find({ ownerHold: { $type: 'object' } })
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    const leaking: Types.ObjectId[] =
      held.length === 0
        ? []
        : await this.offerModel
            .distinct('establishmentId', {
              establishmentId: { $in: held.map(shop => shop._id) },
              status: { $in: [OfferStatus.ACTIVE, OfferStatus.SOLD_OUT] },
              availableUntil: { $gt: now },
            })
            .exec();
    const due = new Map<string, Types.ObjectId>();
    for (const id of [...divergent.map(shop => shop._id), ...leaking]) {
      due.set(String(id), id);
    }
    for (const id of due.values()) {
      const done = await this.syncShopSafely(id);
      if (done === FAILED) {
        summary.failed += 1;
      } else if (done !== null && done.action !== 'none') {
        summary[done.action] += 1;
      }
    }
    return summary;
  }

  /** `syncShop`, its failure logged and answered FAILED. */
  private async syncShopSafely(id: Types.ObjectId): Promise<ShopHoldSync | null | typeof FAILED> {
    try {
      const synced = await this.syncShop(id);
      return synced;
    } catch (error) {
      this.logger.error(
        `Owner hold sync failed for shop ${String(id)}: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return FAILED;
    }
  }
}
