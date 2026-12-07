import { subscriptionPrice, UserRole } from '@foodwaste/shared';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { PRODUCT_NAME } from '../../common/constants/product.constant';
import { CacheService } from '../../common/services/cache.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { forgetStoreReads } from '../../establishments/utils/forget-store-reads.util';
import { establishmentDetailCacheKey } from '../../establishments/utils/establishment-cache-key.util';
import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  resolveLocationManagerPoint,
  type EstablishmentScopeCaller,
} from '../../establishments/utils/establishment-scope.util';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { InitiatePaymentResponseDto, SubscriptionStatusResponseDto } from '../dto/subscription.dto';
import { nextSubscriptionExpiry, toSubscriptionCycle } from '../subscription-period';
import { KonnectService } from './konnect.service';

import { appError } from '../../common/errors';

type SubscriptionFields = Pick<
  EstablishmentDocument,
  | 'subscriptionStatus'
  | 'subscriptionTier'
  | 'subscriptionCycle'
  | 'trialEndsAt'
  | 'subscriptionExpiresAt'
>;

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);

  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly konnectService: KonnectService,
    private readonly eventBus: EventBusService,
    private readonly cacheService: CacheService,
    private readonly storePages: StorePageRevalidationService,
  ) {}

  async getStatus(
    merchantId: string,
    establishmentId?: string,
  ): Promise<SubscriptionStatusResponseDto> {
    const establishment = await this.findMerchantEstablishment(merchantId, establishmentId);
    return SubscriptionService.toStatus(establishment);
  }

  /**
   * The status for whoever asks: a merchant's own establishment (`getStatus`),
   * a location manager's assigned point only - a read, never a payment. A
   * manager naming another point, or with no assignment, is refused (403).
   */
  async getStatusFor(
    caller: EstablishmentScopeCaller,
    establishmentId?: string,
  ): Promise<SubscriptionStatusResponseDto> {
    if (caller.role !== UserRole.LOCATION_MANAGER) {
      const own = await this.getStatus(caller.userId, establishmentId);
      return own;
    }
    const point = await resolveLocationManagerPoint(
      this.establishmentModel,
      caller,
      establishmentId,
    );
    const establishment = await this.establishmentModel
      .findById(point)
      .select(
        'subscriptionStatus subscriptionTier subscriptionCycle trialEndsAt subscriptionExpiresAt',
      )
      .lean<SubscriptionFields>();
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    return SubscriptionService.toStatus(establishment);
  }

  private static toStatus(establishment: SubscriptionFields): SubscriptionStatusResponseDto {
    return {
      subscriptionStatus: establishment.subscriptionStatus,
      ...(establishment.subscriptionTier
        ? { subscriptionTier: establishment.subscriptionTier }
        : {}),
      ...(establishment.subscriptionCycle
        ? { subscriptionCycle: establishment.subscriptionCycle }
        : {}),
      ...(establishment.trialEndsAt ? { trialEndsAt: establishment.trialEndsAt } : {}),
      ...(establishment.subscriptionExpiresAt
        ? { subscriptionExpiresAt: establishment.subscriptionExpiresAt }
        : {}),
      canPublishOffers: establishment.subscriptionStatus !== 'suspended',
    };
  }

  async initiatePayment(
    merchantId: string,
    tier: 'standard' | 'pro',
    cycle: 'monthly' | 'yearly',
    establishmentId?: string,
  ): Promise<InitiatePaymentResponseDto> {
    const establishment = await this.findMerchantEstablishment(merchantId, establishmentId);

    if (establishment.subscriptionStatus === 'paid' && establishment.subscriptionExpiresAt) {
      const daysRemaining = Math.ceil(
        (establishment.subscriptionExpiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000),
      );
      if (daysRemaining > 7) {
        throw new BadRequestException(
          appError('SUBSCRIPTION_RENEW_TOO_EARLY', { days: daysRemaining }),
        );
      }
    }

    const merchant = await this.userModel
      .findById(merchantId)
      .select('firstName lastName email')
      .lean()
      .exec();

    if (!merchant) {
      throw new NotFoundException(appError('MERCHANT_NOT_FOUND'));
    }

    // TTC, from the one price table the dashboard also shows (`@foodwaste/shared`).
    const amount = subscriptionPrice(tier, cycle).ttcMillimes;
    const token = `SUB${Date.now().toString(36)}`;

    const tierLabel = tier === 'standard' ? 'Standard' : 'Pro';
    const cycleLabel = cycle === 'monthly' ? 'mensuel' : 'annuel';

    await this.establishmentModel
      .findByIdAndUpdate(establishment._id, {
        $set: { pendingTier: tier, pendingCycle: cycle, pendingAmountMillimes: amount },
      })
      .exec();

    const result = await this.konnectService.initPayment({
      amount,
      firstName: merchant.firstName ?? '',
      lastName: merchant.lastName ?? '',
      email: merchant.email,
      orderId: token,
      description: `${PRODUCT_NAME} — Abonnement ${tierLabel} (${cycleLabel})`,
    });

    await this.establishmentModel
      .findByIdAndUpdate(establishment._id, {
        $set: { lastPaymentRef: result.paymentRef },
      })
      .exec();
    // The owner's `GET /establishments/:id` shows the pending plan; never throws.
    await this.cacheService.del(establishmentDetailCacheKey(establishment._id.toString()));

    this.logger.log(
      `Payment initiated for establishment ${establishment._id.toString()}: tier=${tier}, cycle=${cycle}, ref=${result.paymentRef}`,
    );

    return {
      payUrl: result.payUrl,
      paymentRef: result.paymentRef,
    };
  }

  async handleWebhook(payload: Record<string, unknown>): Promise<void> {
    const paymentRef = payload['payment_ref'] as string | undefined;
    if (!paymentRef) {
      this.logger.warn('Konnect webhook received without payment_ref');
      return;
    }

    const details = await this.konnectService.getPaymentDetails(paymentRef);
    const status = details.payment?.status;

    if (status !== 'completed') {
      this.logger.log(`Konnect webhook: payment ${paymentRef} status=${status} — ignoring`);
      return;
    }

    const establishment = await this.establishmentModel
      .findOne({ lastPaymentRef: paymentRef })
      .exec();

    if (!establishment) {
      this.logger.warn(`Konnect webhook: no establishment found for paymentRef=${paymentRef}`);
      return;
    }

    if (establishment.subscriptionStatus === 'paid' && establishment.subscriptionExpiresAt) {
      const daysRemaining = Math.ceil(
        (establishment.subscriptionExpiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000),
      );
      if (daysRemaining > 7) {
        this.logger.log(
          `Konnect webhook: establishment ${establishment._id.toString()} already has active subscription — skipping duplicate`,
        );
        return;
      }
    }

    const tier = (establishment.get('pendingTier') === 'pro' ? 'pro' : 'standard') as
      'standard' | 'pro';
    const cycle = toSubscriptionCycle(establishment.get('pendingCycle'));

    // Confirm the amount actually captured matches what this payment was
    // started for. `status === 'completed'` says a payment succeeded, not that
    // it succeeded for the right price — without this, a completed payment for
    // one month grants whatever `pendingTier`/`pendingCycle` currently say,
    // including a yearly Pro subscription.
    //
    // Mirrors the equivalent guard in konnect-order.service.ts; the order flow
    // has always had it and this one did not. Do not grant on a mismatch: the
    // pending fields are left in place so the discrepancy stays visible for
    // reconciliation rather than being silently consumed.
    const expectedMillimes = SubscriptionService.expectedAmount(establishment, tier, cycle);
    const paidMillimes = details.payment?.amount;

    if (paidMillimes !== expectedMillimes) {
      this.logger.error(
        `Konnect webhook: amount mismatch for ref=${paymentRef}, establishment=${establishment._id.toString()}. ` +
          `Expected ${expectedMillimes} millimes for ${tier}/${cycle}, got ${String(paidMillimes)}. Subscription NOT activated.`,
      );
      return;
    }

    // Only a still-running paid subscription carries days worth keeping; a
    // lapsed or trial one restarts from now.
    const currentExpiry =
      establishment.subscriptionStatus === 'paid' ? establishment.subscriptionExpiresAt : undefined;

    const subscriptionExpiresAt = nextSubscriptionExpiry(cycle, currentExpiry);

    await this.establishmentModel
      .findByIdAndUpdate(establishment._id, {
        $set: {
          subscriptionStatus: 'paid',
          subscriptionTier: tier,
          subscriptionCycle: cycle,
          subscriptionExpiresAt,
          isActive: true,
        },
        $unset: { pendingTier: 1, pendingCycle: 1, pendingAmountMillimes: 1 },
      })
      .exec();
    // The shop reopens (`isActive`) on every cached read and on its public
    // page at once, not when the cached copies expire.
    await forgetStoreReads(
      { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
      {
        id: establishment._id.toString(),
        googlePlaceId: establishment.googlePlaceId,
        publicSlug: establishment.publicSlug,
      },
    );

    await this.eventBus.emit('establishment.subscription.activated', {
      establishmentId: establishment._id.toString(),
      establishmentName: establishment.name,
      ownerId: establishment.ownerId.toString(),
      tier,
      cycle,
      subscriptionExpiresAt,
      paymentRef,
    });

    this.logger.log(
      `Subscription activated for establishment ${establishment._id.toString()}: tier=${tier}, cycle=${cycle}, expires=${subscriptionExpiresAt.toISOString()}`,
    );
  }

  /**
   * The amount the pending payment must have captured: the TTC stored when it
   * was started, so a payment started before a price change is checked
   * against what the merchant was asked to pay, not against the table at
   * webhook time. A payment started before that field existed has none and is
   * checked against the table. Only `initiatePayment` writes the field, always
   * a positive whole number of millimes; anything else is treated as absent.
   */
  private static expectedAmount(
    establishment: EstablishmentDocument,
    tier: 'standard' | 'pro',
    cycle: 'monthly' | 'yearly',
  ): number {
    const stored: unknown = establishment.get('pendingAmountMillimes');
    return typeof stored === 'number' && Number.isSafeInteger(stored) && stored > 0
      ? stored
      : subscriptionPrice(tier, cycle).ttcMillimes;
  }

  /**
   * The merchant's check after the provider's redirect. `success` is what the
   * provider says of the payment; the establishment it paid for is named only
   * to its owner, so a merchant holding someone else's reference learns no
   * shop id from it.
   */
  async handlePaymentCallback(
    paymentRef: string,
    merchantId: string,
  ): Promise<{ success: boolean; establishmentId?: string }> {
    const details = await this.konnectService.getPaymentDetails(paymentRef);

    if (details.payment?.status !== 'completed') {
      return { success: false };
    }

    const establishment = await this.establishmentModel
      .findOne({ lastPaymentRef: paymentRef, ownerId: new Types.ObjectId(merchantId) })
      .select('_id')
      .lean()
      .exec();

    return {
      success: true,
      ...(establishment ? { establishmentId: establishment._id.toString() } : {}),
    };
  }

  private async findMerchantEstablishment(
    merchantId: string,
    establishmentId?: string,
  ): Promise<EstablishmentDocument> {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(merchantId) };
    if (establishmentId) {
      query['_id'] = new Types.ObjectId(establishmentId);
    }

    const establishment = await this.establishmentModel.findOne(query).exec();

    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    if (establishment.ownerId.toString() !== merchantId) {
      throw new ForbiddenException(appError('SUBSCRIPTION_NOT_YOURS'));
    }

    return establishment;
  }
}
