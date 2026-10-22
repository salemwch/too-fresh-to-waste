import { randomUUID } from 'node:crypto';

import {
  ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER,
  OrderIssueReason,
  checkOrderIssueEligibility,
  isOrderIssuePhotoRequired,
} from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { appError } from '../common/errors';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';
import { isDuplicateKeyError } from '../common/utils/mongo.utils';
import { Order } from '../orders/schemas/order.schema';

import type { CreateOrderIssueDto, OrderIssueResponseDto } from './dto/order-issue.dto';
import { processOrderIssuePhoto, type OrderIssuePhotoInput } from './order-issue-photo.util';
import { OrderIssuesPrivacyService } from './order-issues-privacy.service';
import { OrderIssue } from './schemas/order-issue.schema';
import { SupportCaseMailerService } from './support-case-mailer.service';

/** What the rules read from the order; nothing else is loaded. */
const ORDER_RULE_FIELDS =
  'customerId establishmentId status paymentStatus paymentProvider deliveryMode paidAt ' +
  'pickedUpAt deliveredAt completedAt expiresAt pickupDetails.actualPickupTime';

interface OrderRuleDoc {
  _id: Types.ObjectId;
  customerId: Types.ObjectId;
  establishmentId: Types.ObjectId;
  status: Order['status'];
  paymentStatus?: Order['paymentStatus'];
  paymentProvider?: string;
  deliveryMode?: 'pickup' | 'delivery';
  paidAt?: Date;
  pickedUpAt?: Date;
  deliveredAt?: Date;
  completedAt?: Date;
  expiresAt?: Date;
  pickupDetails?: { actualPickupTime?: Date };
}

/**
 * Consumer issue reports (`.claude/work/order-issue-reports.md`). Every rule is
 * checked before anything is uploaded, in this order: the order exists and is
 * the caller's, the reason is open for it now (`checkOrderIssueEligibility`),
 * the text and photo rules (required, then decodable: the photo is re-encoded
 * here), and only then no report exists yet. Then the upload is recorded as
 * an intent, the photo uploaded, the report inserted, the intent settled, and
 * support emailed. A crash between upload and insert leaves the intent, and
 * the private-upload sweep deletes the photo.
 */
@Injectable()
export class OrderIssuesService {
  private readonly logger = new Logger(OrderIssuesService.name);

  constructor(
    @InjectModel(OrderIssue.name) private readonly issueModel: Model<OrderIssue>,
    @InjectModel(Order.name) private readonly orderModel: Model<Order>,
    private readonly storage: SupabaseStorageService,
    private readonly mailer: SupportCaseMailerService,
    private readonly privacy: OrderIssuesPrivacyService,
  ) {}

  async create(
    orderId: string,
    consumerId: string,
    dto: CreateOrderIssueDto,
    photo: OrderIssuePhotoInput | undefined,
    now: Date = new Date(),
  ): Promise<OrderIssueResponseDto> {
    const order = await this.loadOwnedOrder(orderId, consumerId);

    const eligibility = checkOrderIssueEligibility(order, dto.reason, now);
    if (!eligibility.eligible) {
      throw new BadRequestException(appError(eligibility.code));
    }

    const description = dto.description?.trim() ?? '';
    if (
      dto.reason === OrderIssueReason.OTHER &&
      description.length < ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER
    ) {
      throw new BadRequestException(
        appError('ORDER_ISSUE_DESCRIPTION_REQUIRED', {
          min: ORDER_ISSUE_DESCRIPTION_MIN_FOR_OTHER,
        }),
      );
    }
    if (!photo && isOrderIssuePhotoRequired(dto.reason)) {
      throw new BadRequestException(appError('ORDER_ISSUE_PHOTO_REQUIRED'));
    }
    // Photo rules, the contract's third step: decoded and re-encoded before
    // the duplicate check and before upload, so an invalid photo is answered
    // as one whatever else is true, and invalid bytes never reach storage.
    const webp = photo ? await processOrderIssuePhoto(photo) : null;

    // A fast answer for the common case. Not the guarantee: two submissions
    // racing both pass this, and the unique index refuses the second insert.
    if (await this.issueModel.exists({ orderId: order._id })) {
      throw new ConflictException(appError('ORDER_ISSUE_ALREADY_REPORTED'));
    }

    const photoPath = webp ? `order-issues/${order._id.toString()}/${randomUUID()}.webp` : null;
    if (webp && photoPath) {
      // Before the upload, so no stored photo is ever unaccounted for. A
      // failed upload keeps the intent too: a timeout can hide an upload that
      // landed, and the sweep's delete of a missing object is harmless.
      await this.privacy.recordUploadIntent(photoPath);
      await this.storage.uploadPrivateObject(photoPath, webp, 'image/webp');
    }

    let issue: OrderIssue & { _id: Types.ObjectId; createdAt?: Date };
    try {
      issue = (await this.issueModel.create({
        orderId: order._id,
        consumerId: order.customerId,
        establishmentId: order.establishmentId,
        reason: dto.reason,
        description: description === '' ? null : description,
        photoPath,
      })) as unknown as OrderIssue & { _id: Types.ObjectId; createdAt?: Date };
    } catch (error) {
      // The report was not stored, so neither may its photo be.
      if (photoPath && (await this.deleteOrphanPhoto(photoPath))) {
        await this.privacy.settleUploadIntent(photoPath);
      }
      if (isDuplicateKeyError(error)) {
        throw new ConflictException(appError('ORDER_ISSUE_ALREADY_REPORTED'));
      }
      throw error;
    }
    if (photoPath) {
      await this.privacy.settleUploadIntent(photoPath);
    }

    try {
      await this.privacy.eraseIfConsumerClosed(order.customerId);
    } catch (error) {
      // The report stands; the sweep finishes an erasure for a closed account.
      this.logger.error(
        `Report ${issue._id.toString()}: closed-account check failed, left to the sweep: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    this.mailer.dispatchIssueReport(issue._id);

    return {
      id: issue._id.toString(),
      reason: issue.reason,
      status: issue.status,
      createdAt: (issue.createdAt ?? now).toISOString(),
    };
  }

  /** The caller's report on this order, or null when there is none. */
  async findForOrder(orderId: string, consumerId: string): Promise<OrderIssueResponseDto | null> {
    const order = await this.loadOwnedOrder(orderId, consumerId);
    const issue = await this.issueModel
      .findOne({ orderId: order._id })
      .select('reason status createdAt')
      .lean();
    if (!issue) {
      return null;
    }
    return {
      id: issue._id.toString(),
      reason: issue.reason,
      status: issue.status,
      createdAt: (issue.createdAt ?? new Date(0)).toISOString(),
    };
  }

  /**
   * 404 when the order does not exist, 403 when it is someone else's: the
   * same answers every other order route gives (OrdersService.findById).
   */
  private async loadOwnedOrder(orderId: string, consumerId: string): Promise<OrderRuleDoc> {
    const order = (await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .select(ORDER_RULE_FIELDS)
      .lean()) as OrderRuleDoc | null;
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
    if (order.customerId.toString() !== consumerId) {
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }
    return order;
  }

  /** True when the photo is gone. False keeps its intent, so the sweep retries it. */
  private async deleteOrphanPhoto(photoPath: string): Promise<boolean> {
    try {
      await this.storage.deletePrivateObject(photoPath);
      return true;
    } catch (error) {
      // The caller's answer (409 or the original error) is what matters to
      // them; the intent stays and the private-upload sweep deletes it later.
      this.logger.error(
        `Orphan issue photo ${photoPath} could not be deleted, left to the sweep: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
