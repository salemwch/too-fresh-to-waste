import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, PipelineStage, isValidObjectId } from 'mongoose';
import { OrderStatus, PaymentStatus as OrderPaymentStatus } from '@foodwaste/shared';

import { OrderRefundedEvent } from '../../common/events';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { Offer, type OfferDocument } from '../../offers/schemas/offer.schema';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { releaseReservation } from '../../orders/utils/offer-inventory.util';
import {
  assertCancellableBeforePickup,
  claimCancellation,
} from '../../orders/utils/order-cancellation.util';
import { CommissionService } from '../../payments/services/commission.service';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { RefundRequest, RefundRequestDocument } from '../../payments/schemas/refund-request.schema';
import {
  AdminCancelOrderDto,
  AdminRefundOrderDto,
  AdminOrderQueryDto,
} from '../dto/admin-order-query.dto';
import { AdminAction } from '../interfaces/admin-analytics.interface';
import { AdminAuditService } from './admin-audit.service';

import { appError } from '../../common/errors';
// ─── Interfaces ──────────────────────────────────────────────────────────────

export interface AdminOrderStats {
  totalOrders: number;
  activeOrders: number;
  disputeRate: number;
  totalRevenue: number;
  countByStatus: Record<string, number>;
  countByPaymentStatus: Record<string, number>;
  refundTotal: number;
}

interface AuditContext {
  adminId: string;
  adminEmail: string;
  ipAddress: string;
  userAgent: string;
}

// ─── Select fields for list vs detail ────────────────────────────────────────

const LIST_PROJECT: Record<string, 1> = {
  orderNumber: 1,
  status: 1,
  paymentStatus: 1,
  paymentProvider: 1,
  'pricing.total': 1,
  'pricing.currency': 1,
  'paymentDetails.method': 1,
  createdAt: 1,
  cancellationReason: 1,
  refundReason: 1,
  deliveryMode: 1,
  // The join keys must survive this projection: an inclusion `$project` drops
  // every unlisted field, so without these the `$lookup` stages below match on
  // a missing localField and every joined name comes back null. They are
  // removed again by the `$unset` after the reshape.
  customerId: 1,
  merchantId: 1,
  establishmentId: 1,
  driverId: 1,
};

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class OrderManagementService {
  private readonly logger = new Logger(OrderManagementService.name);

  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(RefundRequest.name)
    private readonly refundRequestModel: Model<RefundRequestDocument>,
    private readonly konnectOrderService: KonnectOrderService,
    private readonly commissionService: CommissionService,
    private readonly auditService: AdminAuditService,
    private readonly regexSecurityUtil: RegexSecurityUtil,
    private readonly eventBus: EventBusService,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
  ) {}

  // ── List Orders ───────────────────────────────────────────────────────────

  async listOrders(
    query: AdminOrderQueryDto,
  ): Promise<{ data: Record<string, unknown>[]; total: number; page: number; limit: number }> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const match = this.buildMatch(query);
    const sortField = query.sortBy ?? 'createdAt';
    const sortOrder = query.sortOrder === 'asc' ? 1 : -1;

    const pipeline: PipelineStage[] = [
      { $match: match },
      { $sort: { [sortField]: sortOrder } as Record<string, 1 | -1> },
      { $skip: skip },
      { $limit: limit },
      { $project: LIST_PROJECT },
      // Customer lookup (name + email)
      {
        $lookup: {
          from: 'users',
          localField: 'customerId',
          foreignField: '_id',
          pipeline: [{ $project: { firstName: 1, lastName: 1, email: 1 } }],
          as: '_customer',
        },
      },
      { $unwind: { path: '$_customer', preserveNullAndEmptyArrays: true } },
      // Merchant lookup (name + email)
      {
        $lookup: {
          from: 'users',
          localField: 'merchantId',
          foreignField: '_id',
          pipeline: [{ $project: { firstName: 1, lastName: 1, email: 1 } }],
          as: '_merchant',
        },
      },
      { $unwind: { path: '$_merchant', preserveNullAndEmptyArrays: true } },
      // Establishment lookup (name)
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          pipeline: [{ $project: { name: 1 } }],
          as: '_establishment',
        },
      },
      { $unwind: { path: '$_establishment', preserveNullAndEmptyArrays: true } },
      // Driver lookup (name) — absent on pickup and unaccepted delivery orders
      {
        $lookup: {
          from: 'users',
          localField: 'driverId',
          foreignField: '_id',
          pipeline: [{ $project: { firstName: 1, lastName: 1 } }],
          as: '_driver',
        },
      },
      { $unwind: { path: '$_driver', preserveNullAndEmptyArrays: true } },
      // Reshape
      {
        $addFields: {
          customer: {
            name: { $concat: ['$_customer.firstName', ' ', '$_customer.lastName'] },
            email: '$_customer.email',
          },
          merchant: {
            name: { $concat: ['$_merchant.firstName', ' ', '$_merchant.lastName'] },
            email: '$_merchant.email',
          },
          establishment: { name: '$_establishment.name' },
          driver: {
            $cond: [
              { $ifNull: ['$driverId', false] },
              {
                _id: '$driverId',
                name: { $concat: ['$_driver.firstName', ' ', '$_driver.lastName'] },
              },
              null,
            ],
          },
        },
      },
      {
        $unset: [
          '_customer',
          '_merchant',
          '_establishment',
          '_driver',
          'customerId',
          'merchantId',
          'establishmentId',
          'driverId',
        ],
      },
    ];

    const [data, countResult] = await Promise.all([
      this.orderModel.aggregate(pipeline).exec(),
      this.orderModel.countDocuments(match),
    ]);

    return { data, total: countResult, page, limit };
  }

  // ── Order Detail ──────────────────────────────────────────────────────────

  async getOrderDetail(orderId: string): Promise<Record<string, unknown>> {
    if (!isValidObjectId(orderId)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const pipeline: PipelineStage[] = [
      { $match: { _id: new Types.ObjectId(orderId) } },
      // Customer
      {
        $lookup: {
          from: 'users',
          localField: 'customerId',
          foreignField: '_id',
          pipeline: [{ $project: { firstName: 1, lastName: 1, email: 1, phone: 1 } }],
          as: '_customer',
        },
      },
      { $unwind: { path: '$_customer', preserveNullAndEmptyArrays: true } },
      // Merchant
      {
        $lookup: {
          from: 'users',
          localField: 'merchantId',
          foreignField: '_id',
          pipeline: [{ $project: { firstName: 1, lastName: 1, email: 1, phone: 1 } }],
          as: '_merchant',
        },
      },
      { $unwind: { path: '$_merchant', preserveNullAndEmptyArrays: true } },
      // Establishment
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          pipeline: [{ $project: { name: 1, address: 1 } }],
          as: '_establishment',
        },
      },
      { $unwind: { path: '$_establishment', preserveNullAndEmptyArrays: true } },
      // Driver — null on pickup orders and on delivery orders nobody has
      // accepted yet, so the unwind must preserve empty.
      {
        $lookup: {
          from: 'users',
          localField: 'driverId',
          foreignField: '_id',
          pipeline: [{ $project: { firstName: 1, lastName: 1, email: 1, phoneNumber: 1 } }],
          as: '_driver',
        },
      },
      { $unwind: { path: '$_driver', preserveNullAndEmptyArrays: true } },
      // Refund request (if exists)
      {
        $lookup: {
          from: 'refund_requests',
          localField: '_id',
          foreignField: 'orderId',
          pipeline: [{ $project: { reason: 1, status: 1, amount: 1, notes: 1, createdAt: 1 } }],
          as: '_refundRequests',
        },
      },
      // Reshape
      {
        $addFields: {
          customer: {
            _id: '$_customer._id',
            name: { $concat: ['$_customer.firstName', ' ', '$_customer.lastName'] },
            email: '$_customer.email',
            phone: '$_customer.phone',
          },
          merchant: {
            _id: '$_merchant._id',
            name: { $concat: ['$_merchant.firstName', ' ', '$_merchant.lastName'] },
            email: '$_merchant.email',
            phone: '$_merchant.phone',
          },
          establishment: {
            _id: '$_establishment._id',
            name: '$_establishment.name',
            address: '$_establishment.address',
          },
          refundRequests: '$_refundRequests',
          // `$ifNull` on the id rather than on the joined doc: a driver who
          // has since been deleted still leaves `driverId` set, and the admin
          // needs to see the order was assigned rather than a silent null.
          driver: {
            $cond: [
              { $ifNull: ['$driverId', false] },
              {
                _id: '$driverId',
                name: { $concat: ['$_driver.firstName', ' ', '$_driver.lastName'] },
                email: '$_driver.email',
                phone: '$_driver.phoneNumber',
              },
              null,
            ],
          },
        },
      },
      { $unset: ['_customer', '_merchant', '_establishment', '_driver', '_refundRequests'] },
    ];

    const [order] = await this.orderModel.aggregate(pipeline).exec();
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
    return order as Record<string, unknown>;
  }

  // ── Order Stats ───────────────────────────────────────────────────────────

  async getOrderStats(): Promise<AdminOrderStats> {
    const [result] = await this.orderModel
      .aggregate([
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  totalOrders: { $sum: 1 },
                  totalRevenue: {
                    $sum: {
                      $cond: [
                        { $in: ['$status', ['completed', 'picked_up', 'delivered']] },
                        '$pricing.total',
                        0,
                      ],
                    },
                  },
                  cancelledCount: {
                    $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] },
                  },
                },
              },
            ],
            byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            byPaymentStatus: [{ $group: { _id: '$paymentStatus', count: { $sum: 1 } } }],
            refunds: [
              {
                $match: {
                  paymentStatus: { $in: ['refunded', 'refund_pending', 'partially_refunded'] },
                },
              },
              { $group: { _id: null, total: { $sum: '$pricing.total' } } },
            ],
            active: [
              {
                $match: {
                  status: {
                    $in: [
                      'pending',
                      'pending_payment',
                      'reserved',
                      'confirmed',
                      'ready_for_pickup',
                      'driver_assigned',
                      'out_for_delivery',
                    ],
                  },
                },
              },
              { $count: 'count' },
            ],
          },
        },
      ])
      .exec();

    const totals = result.totals[0] ?? { totalOrders: 0, totalRevenue: 0, cancelledCount: 0 };
    const activeCount = result.active[0]?.count ?? 0;
    const refundTotal = result.refunds[0]?.total ?? 0;

    const countByStatus: Record<string, number> = {};
    for (const item of result.byStatus) {
      countByStatus[item._id] = item.count;
    }

    const countByPaymentStatus: Record<string, number> = {};
    for (const item of result.byPaymentStatus) {
      countByPaymentStatus[item._id] = item.count;
    }

    const disputeRate = totals.totalOrders > 0 ? totals.cancelledCount / totals.totalOrders : 0;

    return {
      totalOrders: totals.totalOrders,
      activeOrders: activeCount,
      disputeRate: Math.round(disputeRate * 10000) / 10000,
      totalRevenue: Math.round(totals.totalRevenue * 100) / 100,
      countByStatus,
      countByPaymentStatus,
      refundTotal: Math.round(refundTotal * 100) / 100,
    };
  }

  // ── Admin Cancel Order ────────────────────────────────────────────────────

  async adminCancelOrder(
    orderId: string,
    dto: AdminCancelOrderDto,
    audit: AuditContext,
  ): Promise<Record<string, unknown>> {
    if (!isValidObjectId(orderId)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const order = await this.orderModel.findById(orderId);
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    const terminalStatuses: string[] = [
      OrderStatus.COMPLETED,
      OrderStatus.PICKED_UP,
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
      OrderStatus.EXPIRED,
      OrderStatus.REFUNDED,
    ];

    if (terminalStatuses.includes(order.status)) {
      throw new BadRequestException(appError('ORDER_CANNOT_BE_CANCELLED'));
    }
    // After the driver's pickup, only the failed-delivery workflow may end it.
    assertCancellableBeforePickup(order.status);

    const refund =
      order.paymentProvider === 'konnect' && order.paymentStatus === OrderPaymentStatus.PAID;

    const session = await this.orderModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        // Claim first, on the status read above: a pickup, delivery, expiry or
        // second cancellation in between wins, and nothing below runs.
        await claimCancellation(
          this.orderModel,
          order,
          {
            status: OrderStatus.CANCELLED,
            cancellationReason: `[Admin] ${dto.reason}`,
            cancelledAt: new Date(),
            ...(refund ? { paymentStatus: OrderPaymentStatus.REFUND_PENDING } : {}),
          },
          session,
        );

        if (refund) {
          await this.konnectOrderService.processRefundRequest(
            order,
            new Types.ObjectId(audit.adminId),
            'merchant_cancel',
            session,
          );
        }

        // Every other cancellation path returns the reservation; this one
        // never did, so the stock stayed reserved forever.
        await releaseReservation(this.offerModel, order.items, session);
      });
    } finally {
      await session.endSession();
    }

    await this.auditService.createAuditLog({
      action: AdminAction.ORDER_CANCELLED,
      adminId: audit.adminId,
      adminEmail: audit.adminEmail,
      targetType: 'order',
      targetId: orderId,
      reason: dto.reason,
      metadata: { orderNumber: order.orderNumber },
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });

    this.logger.log(`Admin ${audit.adminEmail} cancelled order ${order.orderNumber}`);
    return this.getOrderDetail(orderId);
  }

  // ── Admin Issue Refund ────────────────────────────────────────────────────

  async adminIssueRefund(
    orderId: string,
    dto: AdminRefundOrderDto,
    audit: AuditContext,
  ): Promise<Record<string, unknown>> {
    if (!isValidObjectId(orderId)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const order = await this.orderModel.findById(orderId);
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    if (order.paymentProvider !== 'konnect') {
      const refunded = await this.recordOfflineRefund(order, dto, audit);
      return refunded;
    }

    const refundableStatuses: string[] = [OrderPaymentStatus.PAID, OrderPaymentStatus.HELD];

    if (!refundableStatuses.includes(order.paymentStatus)) {
      throw new BadRequestException(appError('ORDER_NOT_REFUNDABLE'));
    }

    // Check for existing refund request
    // A case for a stray payment (reason 'anomalous_payment') is about a
    // different capture, not the one this refunds.
    const existingRefund = await this.refundRequestModel.findOne({
      orderId: new Types.ObjectId(orderId),
      reason: { $ne: 'anomalous_payment' },
      status: { $in: ['pending', 'approved'] },
    });

    if (existingRefund) {
      throw new BadRequestException(appError('REFUND_ALREADY_REQUESTED'));
    }

    const session = await this.orderModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        await this.konnectOrderService.processRefundRequest(
          order,
          new Types.ObjectId(audit.adminId),
          'merchant_cancel',
          session,
        );

        /*
         * Unwind the commission. This path accepts `paymentStatus: PAID`, which
         * is exactly what an order carries *after* pickup confirmation — so by
         * the time an admin refunds, the order has usually already accrued its
         * 19% and may have settled part of the merchant's balance.
         *
         * Both directions have to move. Dropping only the accrual would leave
         * the merchant permanently short by whatever was settled from a sale
         * that no longer exists; dropping only the settlement would hand him
         * free commission. `reverseForOrder` is a no-op when the order never
         * reached pickup, so cancel-before-pickup stays correct.
         */
        await this.commissionService.reverseForOrder(
          {
            establishmentId: order.establishmentId as Types.ObjectId,
            merchantId: order.merchantId as Types.ObjectId,
            orderId: order._id,
            subtotal: order.pricing.subtotal,
          },
          1,
          session,
        );

        order.paymentStatus = OrderPaymentStatus.REFUND_PENDING;
        order.refundReason = `[Admin] ${dto.reason}`;
        order.status = OrderStatus.REFUNDED;
        await order.save({ session });
      });
    } finally {
      await session.endSession();
    }

    await this.emitRefunded(order._id, dto.reason);

    await this.auditService.createAuditLog({
      action: AdminAction.ORDER_REFUNDED,
      adminId: audit.adminId,
      adminEmail: audit.adminEmail,
      targetType: 'order',
      targetId: orderId,
      reason: dto.reason,
      metadata: {
        notes: dto.notes,
        orderNumber: order.orderNumber,
        amount: order.pricing.total,
      },
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });

    this.logger.log(`Admin ${audit.adminEmail} issued refund for order ${order.orderNumber}`);
    return this.getOrderDetail(orderId);
  }

  /**
   * A refund TFTW did not process: the customer paid in cash (at the counter,
   * or to the driver) and was refunded in person. Nothing is sent to a payment
   * provider; what the system must do is undo the sale's commission effect -
   * the 19% it accrued, or the balance it settled - exactly as an online
   * refund does. See "Refunds" in .claude/work/commission-settlement-model.md.
   *
   * Only a completed sale can be refunded this way; before completion there is
   * no commission to reverse and cancelling is the right action. Idempotent:
   * the REFUNDED status and the ledger's unique (orderId, REVERSAL) index both
   * stop a second reversal.
   */
  private async recordOfflineRefund(
    order: OrderDocument,
    dto: AdminRefundOrderDto,
    audit: AuditContext,
  ): Promise<Record<string, unknown>> {
    const completed: string[] = [
      OrderStatus.PICKED_UP,
      OrderStatus.COMPLETED,
      OrderStatus.DELIVERED,
    ];
    if (!completed.includes(order.status)) {
      throw new BadRequestException(appError('CASH_REFUND_NOT_COMPLETED'));
    }

    const session = await this.orderModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const claimed = await this.orderModel.findOneAndUpdate(
          { _id: order._id, status: { $in: completed } },
          {
            $set: {
              status: OrderStatus.REFUNDED,
              paymentStatus: OrderPaymentStatus.REFUNDED,
              refundReason: `[Admin, refunded in person] ${dto.reason}`,
            },
          },
          { session, new: true },
        );
        if (!claimed) {
          throw new BadRequestException(appError('ORDER_ALREADY_REFUNDED'));
        }

        await this.commissionService.reverseForOrder(
          {
            establishmentId: order.establishmentId as Types.ObjectId,
            merchantId: order.merchantId as Types.ObjectId,
            orderId: order._id,
            subtotal: order.pricing.subtotal,
          },
          1,
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.emitRefunded(order._id, dto.reason);

    await this.auditService.createAuditLog({
      action: AdminAction.ORDER_REFUNDED,
      adminId: audit.adminId,
      adminEmail: audit.adminEmail,
      targetType: 'order',
      targetId: order._id.toString(),
      reason: dto.reason,
      metadata: {
        notes: dto.notes,
        orderNumber: order.orderNumber,
        amount: order.pricing.total,
        offline: true,
        collector: order.paymentControl?.collector ?? null,
      },
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });

    this.logger.log(
      `Admin ${audit.adminEmail} recorded an in-person refund for order ${order.orderNumber}`,
    );
    const detail = await this.getOrderDetail(order._id.toString());
    return detail;
  }

  /**
   * The sale no longer happened: listeners undo what completion did (the
   * charity contribution). Emitted after the refund commits, and never fatal -
   * the refund stands; a lost event is logged at error level so it is visible,
   * and the listener's reversal is idempotent, so replaying it is safe.
   */
  private async emitRefunded(orderId: Types.ObjectId, reason: string): Promise<void> {
    try {
      await this.eventBus.emit(
        'order.refunded',
        new OrderRefundedEvent(orderId.toString(), reason, new Date()),
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit order.refunded for order ${orderId.toString()}: ${(error as Error).message}`,
      );
    }
  }

  // ── Private: Build match filter ───────────────────────────────────────────

  private buildMatch(query: AdminOrderQueryDto): Record<string, unknown> {
    const match: Record<string, unknown> = {};

    if (query.status) {
      match['status'] = query.status;
    }

    if (query.paymentStatus) {
      match['paymentStatus'] = query.paymentStatus;
    }

    if (query.paymentProvider) {
      match['paymentProvider'] = query.paymentProvider;
    }

    if (query.customerId) {
      if (!isValidObjectId(query.customerId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      match['customerId'] = new Types.ObjectId(query.customerId);
    }

    if (query.merchantId) {
      if (!isValidObjectId(query.merchantId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      match['merchantId'] = new Types.ObjectId(query.merchantId);
    }

    if (query.establishmentId) {
      if (!isValidObjectId(query.establishmentId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      match['establishmentId'] = new Types.ObjectId(query.establishmentId);
    }

    if (query.dateFrom || query.dateTo) {
      const dateFilter: Record<string, Date> = {};
      if (query.dateFrom) {
        dateFilter['$gte'] = new Date(query.dateFrom);
      }
      if (query.dateTo) {
        dateFilter['$lte'] = new Date(query.dateTo);
      }
      match['createdAt'] = dateFilter;
    }

    if (query.search) {
      const escaped = this.regexSecurityUtil.escapeRegexPattern(query.search);
      if (escaped) {
        const regex = { $regex: escaped, $options: 'i' };
        match['$or'] = [{ orderNumber: regex }];
      }
    }

    return match;
  }
}
