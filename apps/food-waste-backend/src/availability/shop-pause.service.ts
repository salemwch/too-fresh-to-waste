import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import { appError } from '../common/errors';
import { EstablishmentsService } from '../establishments/establishments.service';
import {
  Establishment,
  type EstablishmentDocument,
  type OrdersPause,
} from '../establishments/schemas/establishment.schema';
import type { EstablishmentViewer } from '../establishments/utils/establishment-visibility.util';
import { OffersService } from '../offers/offers.service';
import { assertApprovedAndTrading, type PublishGateInput } from '../offers/utils/publish-gate.util';

/** What `pause` and `resume` answer: the shop's state after the change. */
export interface ShopPauseState {
  _id: Types.ObjectId;
  paused: boolean;
  ordersPause?: OrdersPause;
  offersChanged: number;
}

/**
 * The store fields `resume` judges: whether the platform lets it trade (its
 * owner hold included: a held shop's Resume is refused), and its pause.
 */
const RESUME_FIELDS =
  'status subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop ownerHold ordersPause';

/**
 * A shop pausing its orders and taking them again, the shop's own decision
 * (`Establishment.ordersPause`). The shop and its offers move together, in
 * one transaction: a pause takes every offer on sale off sale with it
 * (`OffersService.pauseShopOffers`), a resume puts back what the pause took
 * (`OffersService.resumeShopOffers`). While it lasts no offer goes on sale
 * (`assertCanPublish`) and no order is placed (`OrdersService.create`);
 * orders already placed run their course.
 */
@Injectable()
export class ShopPauseService {
  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly establishmentsService: EstablishmentsService,
    private readonly offersService: OffersService,
  ) {}

  /**
   * Pauses the shop (`PATCH /establishments/:id/orders/pause`). The flag is
   * written only on a shop not paused, so of two pauses at once one pauses
   * and the other is told it already is (the loser's write conflicts, and its
   * retry finds the flag).
   *
   * @throws ForbiddenException FORBIDDEN (not shop staff), ESTABLISHMENT_NOT_YOURS
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   * @throws BadRequestException SHOP_ALREADY_PAUSED
   */
  async pause(id: string, actor: EstablishmentViewer): Promise<ShopPauseState> {
    await this.establishmentsService.assertShopStaffOf(id, actor);
    const _id = new Types.ObjectId(id);
    const ordersPause: OrdersPause = { at: new Date(), by: new Types.ObjectId(actor.userId) };

    const offersChanged = await this.inTransaction(async session => {
      const flagged = await this.establishmentModel
        .updateOne({ _id, ordersPause: null }, { $set: { ordersPause } }, { session })
        .exec();
      if (flagged.matchedCount === 0) {
        throw new BadRequestException(appError('SHOP_ALREADY_PAUSED'));
      }
      const paused = await this.offersService.pauseShopOffers(
        _id,
        ordersPause.by,
        ordersPause.at,
        session,
      );
      return paused;
    });

    await this.forgetReads(id);
    return { _id, paused: true, ordersPause, offersChanged };
  }

  /**
   * Takes orders again (`PATCH /establishments/:id/orders/resume`), only
   * while the platform lets the shop trade (`assertApprovedAndTrading`: an
   * administrator's suspension or an ended trial or subscription keeps it
   * paused). The store is read inside the transaction, so a stop or a resume
   * written meanwhile makes this write conflict and the retry judges it.
   *
   * @throws ForbiddenException FORBIDDEN, ESTABLISHMENT_NOT_YOURS, or the
   *         platform's reason the shop cannot trade
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   * @throws BadRequestException SHOP_NOT_PAUSED
   */
  async resume(id: string, actor: EstablishmentViewer): Promise<ShopPauseState> {
    await this.establishmentsService.assertShopStaffOf(id, actor);
    const _id = new Types.ObjectId(id);
    // Its owner hold as the owner's account says now: a hold left behind by
    // an owner ACTIVE again is lifted, one not written yet is written
    // (`OffersService.settleShopOwnerHold`), before the transaction below
    // judges the store.
    await this.offersService.settleShopOwnerHold(_id);

    const offersChanged = await this.inTransaction(async session => {
      const at = new Date();
      const store = await this.establishmentModel
        .findById(_id)
        .select(RESUME_FIELDS)
        .session(session)
        .lean<PublishGateInput>()
        .exec();
      if (!store) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }
      if (!store.ordersPause) {
        throw new BadRequestException(appError('SHOP_NOT_PAUSED'));
      }
      assertApprovedAndTrading(store, at);
      await this.establishmentModel
        .updateOne({ _id }, { $unset: { ordersPause: '' } }, { session })
        .exec();
      const resumed = await this.offersService.resumeShopOffers(_id, at, session);
      return resumed;
    });

    await this.forgetReads(id);
    return { _id, paused: false, offersChanged };
  }

  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.establishmentModel.db.startSession();
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      const result = await session.withTransaction(async () => {
        const value = await work(session);
        return value;
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * After the commit, never before: a read in between would cache the
   * state the transaction replaced. The discovery lists hold offers on sale;
   * the shop's cached read carries its pause.
   */
  private async forgetReads(id: string): Promise<void> {
    await this.offersService.forgetDiscoveryLists();
    await this.establishmentsService.forgetEstablishmentDetail(id);
  }
}
