import { UserRole } from '@foodwaste/shared';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, isValidObjectId } from 'mongoose';

import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  resolveLocationManagerPoint,
  type EstablishmentScopeCaller,
} from '../../establishments/utils/establishment-scope.util';
import { clampCollecting } from '../../orders/utils/commission-model.util';
import { PLATFORM_FOOD_SHARE, SETTLEMENT_THRESHOLD } from '../../orders/utils/order-pricing.util';
import {
  CommissionLedger,
  CommissionLedgerDocument,
  CommissionLedgerType,
} from '../schemas/commission-ledger.schema';

import { appError } from '../../common/errors';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import type { MerchantCommissionStatementDto } from '../dto/merchant-commission-statement.dto';
import { CommissionService } from './commission.service';

/** The statement's shape: its response DTO, so the two cannot drift. */
export type MerchantCommissionStatement = MerchantCommissionStatementDto;

type OwnedEstablishment = Pick<
  EstablishmentDocument,
  'name' | 'commissionDue' | 'commissionCollecting'
> & {
  _id: Types.ObjectId;
};

/**
 * The merchant's own view of their commission.
 *
 * Deliberately **not** the admin view with the names changed. An admin needs
 * drift detection; a merchant needs to understand what they were paid and why,
 * without the arrangement ever reading as a deduction.
 *
 * So this returns the month in the shape a merchant already understands - sold,
 * commission, received - which is identical to any ordinary commission
 * statement. The per-order lumpiness is a payout detail; the month is the
 * truth, and it reconciles to exactly 19%.
 */
@Injectable()
export class MerchantCommissionService {
  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(CommissionLedger.name)
    private readonly ledgerModel: Model<CommissionLedgerDocument>,
    private readonly commissionService: CommissionService,
  ) {}

  private round(value: number): number {
    return parseFloat(value.toFixed(3));
  }

  /**
   * @param establishmentId  One establishment, or `undefined` for every
   *                         establishment the caller owns ("All locations").
   * @param ownerId  From the JWT. Checked against the establishment's owner so
   *                 a merchant cannot read another merchant's balance by id.
   */
  async getStatement(
    establishmentId: string | undefined,
    ownerId: string,
    from?: Date,
    to?: Date,
  ): Promise<MerchantCommissionStatement> {
    const establishments =
      establishmentId === undefined
        ? await this.ownedEstablishments(ownerId)
        : [await this.ownedEstablishment(establishmentId, ownerId)];

    return this.buildStatement(establishments, from, to);
  }

  /**
   * Every establishment the merchant owns, deleted ones included: a balance or
   * a sale recorded this month does not stop being true because the location
   * was later closed.
   */
  private async ownedEstablishments(ownerId: string): Promise<OwnedEstablishment[]> {
    if (!isValidObjectId(ownerId)) {
      return [];
    }
    const owned = await this.establishmentModel
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('_id name commissionDue commissionCollecting')
      .lean<OwnedEstablishment[]>();
    return owned;
  }

  private async ownedEstablishment(
    establishmentId: string,
    ownerId: string,
  ): Promise<OwnedEstablishment> {
    if (!isValidObjectId(establishmentId)) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    const establishment = await this.establishmentModel
      .findById(establishmentId)
      .select('_id name ownerId commissionDue commissionCollecting')
      .lean();

    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    /*
     * Ownership check, not a role check. `@Roles(MERCHANT)` only proves the
     * caller is *a* merchant - without this, any merchant could read any other
     * merchant's outstanding balance by guessing an establishment id.
     */
    if (establishment.ownerId.toString() !== ownerId) {
      throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
    }

    return establishment;
  }

  /**
   * The statement for whoever asks: a merchant's own establishments
   * (`getStatement`), a location manager's assigned point only. A manager
   * naming another point, or with no assignment, is refused (403).
   */
  async getStatementFor(
    caller: EstablishmentScopeCaller,
    establishmentId: string | undefined,
    from?: Date,
    to?: Date,
  ): Promise<MerchantCommissionStatement> {
    if (caller.role !== UserRole.LOCATION_MANAGER) {
      const own = await this.getStatement(establishmentId, caller.userId, from, to);
      return own;
    }
    const point = await this.managerPoint(caller, establishmentId);
    const establishment = await this.establishmentModel
      .findById(point)
      .select('_id name commissionDue commissionCollecting')
      .lean<OwnedEstablishment>();
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    const statement = await this.buildStatement([establishment], from, to);
    return statement;
  }

  /**
   * The one point a location manager's money routes read
   * (`resolveLocationManagerPoint`): their assignment, a 403 without one or
   * for a request naming another point.
   */
  async managerPoint(
    caller: EstablishmentScopeCaller,
    requestedEstablishmentId?: string,
  ): Promise<string> {
    const point = await resolveLocationManagerPoint(
      this.establishmentModel,
      caller,
      requestedEstablishmentId,
    );
    return point;
  }

  private async buildStatement(
    establishments: OwnedEstablishment[],
    from?: Date,
    to?: Date,
  ): Promise<MerchantCommissionStatement> {
    // Default window is the current calendar month - the unit a merchant
    // actually reconciles against, and the one their own books use - in Tunis
    // time, whatever zone the server runs in.
    const now = new Date();
    const start = from ?? TimezoneUtil.getStartOfMonth(now);
    const end = to ?? now;

    // A merchant with no establishment yet has an empty month, not an error.
    const rows =
      establishments.length === 0
        ? []
        : await this.ledgerModel
            .find({
              establishmentId: { $in: establishments.map(e => e._id) },
              createdAt: { $gte: start, $lte: end },
            })
            .sort({ createdAt: -1 })
            .lean();

    let sales = 0;
    let commission = 0;
    let fullPriceOrders = 0;
    let settledOrders = 0;

    for (const row of rows) {
      if (row.type === CommissionLedgerType.ACCRUAL) {
        sales += row.orderSubtotal ?? 0;
        commission += row.amount;
        /*
         * `merchantAmount === orderSubtotal` is what "paid in full" means here.
         * Counting orders without a settlement row instead would need a second
         * pass and would miscount an order settled to the cap exactly.
         */
        if (typeof row.merchantAmount === 'number' && typeof row.orderSubtotal === 'number') {
          if (row.merchantAmount >= row.orderSubtotal) {
            fullPriceOrders += 1;
          } else {
            settledOrders += 1;
          }
        }
      }
    }

    const recentSettlements = rows
      .filter(row => row.type === CommissionLedgerType.SETTLEMENT)
      .slice(0, 10)
      .map(row => ({
        orderId: row.orderId?.toString() ?? null,
        amount: this.round(row.amount),
        merchantAmount: row.merchantAmount ?? null,
        orderSubtotal: row.orderSubtotal ?? null,
        createdAt: (row as unknown as { createdAt: Date }).createdAt.toISOString(),
      }));

    const roundedSales = this.round(sales);
    const roundedCommission = this.round(commission);

    const dueByEstablishment = establishments
      .map(e => ({
        establishmentId: e._id.toString(),
        name: e.name,
        amount: this.round(e.commissionDue ?? 0),
      }))
      .filter(e => e.amount > 0)
      .sort((a, b) => b.amount - a.amount);

    // Summed from the unrounded balances, then rounded once, so the total
    // cannot drift a millime away from the stored figures.
    const commissionDue = this.round(
      establishments.reduce((sum, e) => sum + (e.commissionDue ?? 0), 0),
    );
    /*
     * Per establishment, through the same clamp the engine uses (a round never
     * exceeds its own establishment's balance), then summed. Waiting is what a
     * location owes outside its round, `max(due, 0) - collecting`: a location
     * in credit owes nothing and waits for nothing, so another location's round
     * never shows as a negative wait. `commissionDue` stays the net total, so
     * with a location in credit it is less than collecting + waiting.
     */
    let collecting = 0;
    let waiting = 0;
    for (const e of establishments) {
      const due = e.commissionDue ?? 0;
      const inRound = clampCollecting(e.commissionCollecting ?? 0, due);
      collecting += inRound;
      waiting += Math.max(due, 0) - inRound;
    }

    return {
      commissionDue,
      commissionCollecting: this.round(collecting),
      commissionWaiting: this.round(waiting),
      settlementThreshold: SETTLEMENT_THRESHOLD,
      // The round rule is shown only while the model that runs it is in force.
      roundsActive: this.commissionService.isModelActiveAt(now),
      dueByEstablishment,
      sales: roundedSales,
      commission: roundedCommission,
      received: this.round(roundedSales - roundedCommission),
      rate: PLATFORM_FOOD_SHARE,
      fullPriceOrders,
      settledOrders,
      currency: 'TND',
      recentSettlements,
    };
  }
}
