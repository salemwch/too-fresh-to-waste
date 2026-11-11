import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { isInsideTunisia, type BusinessInfo, type EstablishmentStatus } from '@foodwaste/shared';
import { ClientSession, Connection, Error as MongooseError, Types } from 'mongoose';

import { appError } from '../../common/errors';
import { isDuplicateKeyError } from '../../common/utils/mongo.utils';
import {
  EstablishmentsService,
  type SignupContact,
} from '../../establishments/establishments.service';
import type { EstablishmentDocument } from '../../establishments/schemas/establishment.schema';
import type { UserDocument } from '../../users/schemas/user.schema';

/** The business a merchant sign-up describes, and how to reach it. */
export interface MerchantBusiness {
  businessInfo: BusinessInfo;
  contact: SignupContact;
}

/**
 * Where the establishment goes: a new one, or the still-PENDING one an
 * unverified merchant already had (a Google take-over).
 */
export type EstablishmentTarget =
  { kind: 'create' } | { kind: 'replace-pending'; establishmentId: Types.ObjectId };

export interface MerchantAccount {
  user: UserDocument;
  establishment: EstablishmentDocument;
}

/**
 * The one way a merchant account is written by public sign-up (email or
 * Google): the user and its PENDING establishment in one transaction, so a
 * failure leaves neither. The caller refuses everything it can before calling
 * (`assertBusinessLocation` included) and writes the user in `writeUser`, inside the
 * same session; `establishment.created` is published only after the commit.
 */
@Injectable()
export class MerchantAccountService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly establishmentsService: EstablishmentsService,
  ) {}

  /**
   * The business location a sign-up may use, checked before anything is
   * written. A manual business (no Google place) must be pinned inside
   * Tunisia: 400 `LOCATION_OUTSIDE_TUNISIA`; it has no place id to compare,
   * so duplicates are left to the admin review. A Places business must not be
   * a place an approved establishment holds (`assertPlaceFree`).
   */
  async assertBusinessLocation(businessInfo: BusinessInfo): Promise<void> {
    if (businessInfo.locationSource === 'manual') {
      if (!isInsideTunisia(businessInfo.latitude, businessInfo.longitude)) {
        throw new BadRequestException(appError('LOCATION_OUTSIDE_TUNISIA'));
      }
      return;
    }
    // BusinessInfoDto requires the id for a Places business; a caller that
    // skipped the DTO is refused, never compared against "undefined".
    if (businessInfo.googlePlaceId === undefined) {
      throw new BadRequestException(appError('VALIDATION_FAILED'));
    }
    await this.assertPlaceFree(businessInfo.googlePlaceId);
  }

  /** 409 `LOCATION_ALREADY_REGISTERED` when an approved establishment holds the place. */
  async assertPlaceFree(googlePlaceId: string): Promise<void> {
    if (await this.establishmentsService.isGooglePlaceRegistered(googlePlaceId)) {
      throw new ConflictException(appError('LOCATION_ALREADY_REGISTERED'));
    }
  }

  /** The establishments an earlier sign-up of this owner made: id and status, at most two. */
  async signupEstablishmentsOf(
    ownerId: string,
  ): Promise<{ _id: Types.ObjectId; status: EstablishmentStatus }[]> {
    const found = await this.establishmentsService.findSignupEstablishmentsOf(ownerId);
    return found;
  }

  async commit(
    writeUser: (session: ClientSession) => Promise<UserDocument>,
    business: MerchantBusiness,
    target: EstablishmentTarget = { kind: 'create' },
  ): Promise<MerchantAccount> {
    const session = await this.connection.startSession();
    let account: MerchantAccount;
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      account = await session.withTransaction(async () => {
        const user = await writeUser(session);
        const establishment = await this.writeEstablishment(user, business, target, session);
        return { user, establishment };
      });
    } catch (error) {
      throw this.asClientError(error);
    } finally {
      await session.endSession();
    }
    if (target.kind === 'create') {
      this.establishmentsService.publishCreated(account.establishment, account.user._id.toString());
    }
    return account;
  }

  private async writeEstablishment(
    user: UserDocument,
    { businessInfo, contact }: MerchantBusiness,
    target: EstablishmentTarget,
    session: ClientSession,
  ): Promise<EstablishmentDocument> {
    if (target.kind === 'create') {
      const created = await this.establishmentsService.createFromSignup(
        businessInfo,
        user._id.toString(),
        contact,
        session,
      );
      return created;
    }
    const replaced = await this.establishmentsService.replacePendingFromSignup(
      target.establishmentId,
      businessInfo,
      contact,
      session,
    );
    if (replaced === null) {
      // An admin decided on it since the pre-check: the account is not the
      // never-used sign-up it looked like.
      throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
    }
    return replaced;
  }

  /**
   * A unique index refusing the write, answered as the conflict it is; a
   * schema refusal the DTOs let through, as the invalid input it is (never a
   * 500). Anything else is rethrown as it came.
   */
  private asClientError(error: unknown): unknown {
    if (error instanceof MongooseError.ValidationError) {
      return new BadRequestException(appError('VALIDATION_FAILED'));
    }
    if (!isDuplicateKeyError(error)) {
      return error;
    }
    const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern ?? {};
    return new ConflictException(
      appError('googleId' in keyPattern ? 'GOOGLE_ACCOUNT_EXISTS' : 'EMAIL_ALREADY_REGISTERED'),
    );
  }
}
