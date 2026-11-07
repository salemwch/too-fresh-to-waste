import { UserRole } from '@foodwaste/shared';
import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';
import { Model, Types, PipelineStage, FlattenMaps, type ClientSession } from 'mongoose';

import {
  CreateInventoryItemDto,
  StockUpdateDto,
  ReserveStockDto,
  ReleaseStockDto,
  BulkUpdateStockDto,
  ConfirmSaleDto,
  InventoryFiltersDto,
} from './dto/inventory.dto';
import {
  InventoryItem,
  InventoryItemDocument,
  InventoryStatus,
  StockUpdateReason,
  StockMovement,
  StockAlert,
} from './schemas/inventory-item.schema';

import { appError } from '../common/errors';
import { refIdOf } from '../common/utils/mongo.utils';
import { Offer, type OfferDocument } from '../offers/schemas/offer.schema';
import { Order, type OrderDocument } from '../orders/schemas/order.schema';
import {
  Establishment,
  type EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import {
  assertInEstablishmentScope,
  establishmentScopeMatch,
  resolveRequiredEstablishmentScope,
  type EstablishmentScope,
  type EstablishmentScopeCaller,
} from '../establishments/utils/establishment-scope.util';

/** Who is asking: the fields of `req.user` that decide whose stock they run. */
export type InventoryCaller = EstablishmentScopeCaller;

interface InventoryAnalyticsResult extends Record<string, unknown> {
  totalItems: number;
  totalStock: number;
  totalReservedStock: number;
  totalAvailableStock: number;
  totalValue: number;
  totalRevenue: number;
  averageDiscount: number;
  lowStockItems: number;
  outOfStockItems: number;
  expiredItems: number;
}

/** Plain-object shape returned by aggregate pipelines (no Mongoose Document methods). */
export type InventoryItemLean = FlattenMaps<InventoryItem> & { _id: Types.ObjectId };

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    @InjectModel(InventoryItem.name) private readonly inventoryModel: Model<InventoryItemDocument>,
    private readonly cronLock: CronLockService,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  /**
   * The establishments whose stock the caller runs (`resolveEstablishmentScope`):
   * an administrator every one, a merchant the ones they own, a location
   * manager the one they are assigned to. A manager with no assignment, and
   * a request naming an establishment outside the scope, get a 403
   * (`resolveRequiredEstablishmentScope`), never an empty or replaced answer.
   */
  private async stockScope(
    caller: InventoryCaller,
    requestedEstablishmentId?: string,
  ): Promise<EstablishmentScope> {
    const scope = await resolveRequiredEstablishmentScope(
      this.establishmentModel,
      caller,
      requestedEstablishmentId,
    );
    return scope;
  }

  /** The item, once the caller is known to run its establishment's stock (else 403). */
  private async itemInScope(id: string, caller: InventoryCaller): Promise<InventoryItemDocument> {
    const item = await this.getInventoryItemRaw(id);
    assertInEstablishmentScope(await this.stockScope(caller), item.establishmentId);
    return item;
  }

  /**
   * An item is stock of a real establishment (404) for one of that
   * establishment's own offers: an unknown offer is 404, an offer of another
   * point 400. Checked before anything is written.
   */
  private async assertOfferOfEstablishment(
    offerId: string,
    establishmentId: string,
  ): Promise<void> {
    const [establishment, offer] = await Promise.all([
      this.establishmentModel.exists({ _id: new Types.ObjectId(establishmentId) }).exec(),
      this.offerModel
        .findById(new Types.ObjectId(offerId))
        .select('establishmentId')
        .lean<{ establishmentId?: Types.ObjectId }>()
        .exec(),
    ]);
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    if (!offer) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    if (refIdOf(offer.establishmentId) !== String(establishment._id)) {
      throw new BadRequestException(appError('OFFER_NOT_YOURS'));
    }
  }

  /**
   * A sale is confirmed for an order of the item's own establishment: an
   * unknown order is 404, an order of another point 400.
   */
  private async assertOrderOfEstablishment(
    orderId: string,
    establishmentId: Types.ObjectId,
  ): Promise<void> {
    const order = await this.orderModel
      .findById(new Types.ObjectId(orderId))
      .select('establishmentId')
      .lean<{ establishmentId?: Types.ObjectId }>()
      .exec();
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
    if (refIdOf(order.establishmentId) !== String(establishmentId)) {
      throw new BadRequestException(appError('ORDER_NOT_YOURS'));
    }
  }

  async createInventoryItem(
    createDto: CreateInventoryItemDto,
    caller: InventoryCaller,
  ): Promise<InventoryItemDocument> {
    assertInEstablishmentScope(await this.stockScope(caller), createDto.establishmentId);
    await this.assertOfferOfEstablishment(createDto.offerId, createDto.establishmentId);
    const { userId } = caller;
    try {
      const inventoryItem = new this.inventoryModel({
        ...createDto,
        offerId: new Types.ObjectId(createDto.offerId),
        establishmentId: new Types.ObjectId(createDto.establishmentId),
        currentStock: createDto.initialStock,
        availableStock: createDto.initialStock,
        lastUpdatedBy: userId ? new Types.ObjectId(userId) : undefined,
        lastStockCheck: new Date(),
        stockHistory: [
          {
            quantity: createDto.initialStock,
            previousQuantity: 0,
            newQuantity: createDto.initialStock,
            reason: StockUpdateReason.RESTOCKED,
            notes: 'Initial stock',
            timestamp: new Date(),
            updatedBy: userId ? new Types.ObjectId(userId) : undefined,
          },
        ],
      });

      const saved = await inventoryItem.save();
      this.logger.log(`Inventory item created: ${saved._id}`);
      return saved;
    } catch (error) {
      this.logger.error(
        `Error creating inventory item: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async getInventoryItems(
    filters: InventoryFiltersDto,
    caller: InventoryCaller,
  ): Promise<{
    items: InventoryItemLean[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    // Naming an establishment outside the caller's is refused, never replaced.
    const scope = await this.stockScope(caller, filters.establishmentId);
    try {
      const matchConditions: Record<string, unknown> = { ...establishmentScopeMatch(scope) };

      if (filters.status !== undefined) {
        matchConditions['status'] = filters.status;
      }

      if (filters.category) {
        matchConditions['categories'] = { $in: [filters.category] };
      }

      if (filters.lowStock === true) {
        matchConditions['$expr'] = { $lte: ['$currentStock', '$lowStockThreshold'] };
      }

      if (filters.expiringSoon === true) {
        const daysAhead = filters.expiringInDays ?? 3;
        const expiryThreshold = new Date();
        expiryThreshold.setDate(expiryThreshold.getDate() + daysAhead);
        matchConditions['expiryDate'] = { $lte: expiryThreshold, $gt: new Date() };
      }

      const page = filters.page ?? 1;
      const limit = filters.limit ?? 20;
      const skip = (page - 1) * limit;

      // Parse sort field — handle '-field' prefix for descending
      const configuredSortField = filters.sortBy;
      const sortField =
        configuredSortField === undefined || configuredSortField.length === 0
          ? '-createdAt'
          : configuredSortField;
      const sortDirection: 1 | -1 = sortField.startsWith('-') ? -1 : 1;
      const sortKey = sortField.replace(/^-/, '');

      // Paginate first, then $lookup on small result set
      const pipeline: PipelineStage[] = [
        { $match: matchConditions },
        { $sort: { [sortKey]: sortDirection } },
        { $skip: skip },
        { $limit: limit },
        ...this.getOfferLookupStages(),
        ...this.getEstablishmentLookupStages(),
      ];

      const [items, totalResult] = await Promise.all([
        this.inventoryModel.aggregate<InventoryItemLean>(pipeline),
        this.inventoryModel.countDocuments(matchConditions),
      ]);

      return {
        items,
        total: totalResult,
        page,
        totalPages: Math.ceil(totalResult / limit),
      };
    } catch (error) {
      this.logger.error(
        `Error fetching inventory items: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * Get inventory item with populated offer/establishment (for API responses).
   */
  async getInventoryItem(id: string, caller: InventoryCaller): Promise<InventoryItemLean> {
    const result = await this.findByIdWithLookups(id);
    // `establishmentId` is the looked-up establishment here; refIdOf reads its _id.
    assertInEstablishmentScope(await this.stockScope(caller), result.establishmentId);
    return result;
  }

  /**
   * Internal: get raw document for mutation validation (no joins needed).
   */
  private async getInventoryItemRaw(
    id: string,
    session?: ClientSession,
  ): Promise<InventoryItemDocument> {
    const item = await this.inventoryModel
      .findById(id)
      .session(session ?? null)
      .exec();

    if (!item) {
      throw new NotFoundException(appError('INVENTORY_ITEM_NOT_FOUND'));
    }

    return item;
  }

  async updateStock(
    id: string,
    updateDto: StockUpdateDto,
    caller: InventoryCaller,
  ): Promise<InventoryItemLean> {
    await this.itemInScope(id, caller);
    await this.writeStock(id, updateDto, caller.userId);
    const result = await this.findByIdWithLookups(id);
    return result;
  }

  /**
   * The stock move itself, for a caller already known to run this item's
   * stock; inside `session`'s transaction when one is given.
   */
  private async writeStock(
    id: string,
    updateDto: StockUpdateDto,
    userId: string,
    session?: ClientSession,
  ): Promise<void> {
    try {
      const item = await this.getInventoryItemRaw(id, session);
      const previousQuantity = item.currentStock;
      const newQuantity = Math.max(0, previousQuantity + updateDto.quantity);

      const stockMovement: StockMovement = {
        quantity: updateDto.quantity,
        previousQuantity,
        newQuantity,
        reason: updateDto.reason,
        notes: updateDto.notes,
        orderId: updateDto.orderId ? new Types.ObjectId(updateDto.orderId) : undefined,
        updatedBy: userId ? new Types.ObjectId(userId) : undefined,
        timestamp: new Date(),
      };

      const mutatedItem = await this.inventoryModel.findByIdAndUpdate(
        id,
        {
          $set: {
            currentStock: newQuantity,
            lastStockCheck: new Date(),
            lastUpdatedBy: userId ? new Types.ObjectId(userId) : undefined,
          },
          $push: { stockHistory: stockMovement },
        },
        { new: true, session: session ?? null },
      );

      if (!mutatedItem) {
        throw new NotFoundException(appError('INVENTORY_ITEM_NOT_FOUND'));
      }

      await this.checkAndCreateAlerts(mutatedItem, undefined, session);

      this.logger.log(`Stock updated for item ${id}: ${previousQuantity} -> ${newQuantity}`);
    } catch (error) {
      this.logger.error(
        `Error updating stock: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async reserveStock(
    id: string,
    reserveDto: ReserveStockDto,
    caller: InventoryCaller,
  ): Promise<InventoryItemLean> {
    const { userId } = caller;
    try {
      // A consumer is not scoped to an establishment here, as before; the
      // shop side (merchant, location manager, admin) is.
      const item =
        caller.role === UserRole.CONSUMER
          ? await this.getInventoryItemRaw(id)
          : await this.itemInScope(id, caller);

      if (item.availableStock < reserveDto.quantity) {
        throw new BadRequestException(appError('STOCK_INSUFFICIENT'));
      }

      await this.inventoryModel.findByIdAndUpdate(
        id,
        {
          $inc: { reservedStock: reserveDto.quantity },
          $set: { lastUpdatedBy: userId ? new Types.ObjectId(userId) : undefined },
          $push: {
            stockHistory: {
              quantity: -reserveDto.quantity,
              previousQuantity: item.availableStock,
              newQuantity: item.availableStock - reserveDto.quantity,
              reason: StockUpdateReason.ORDER_PLACED,
              notes: `Reserved for order: ${reserveDto.orderId}`,
              orderId: new Types.ObjectId(reserveDto.orderId),
              updatedBy: userId ? new Types.ObjectId(userId) : undefined,
              timestamp: new Date(),
            },
          },
        },
        { new: true },
      );

      this.logger.log(`Reserved ${reserveDto.quantity} units for order ${reserveDto.orderId}`);
      return this.findByIdWithLookups(id);
    } catch (error) {
      this.logger.error(
        `Error reserving stock: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async releaseStock(
    id: string,
    releaseDto: ReleaseStockDto,
    caller: InventoryCaller,
  ): Promise<InventoryItemLean> {
    const { userId } = caller;
    try {
      const item = await this.itemInScope(id, caller);
      const normalizedReleaseNotes = releaseDto.notes?.trim();

      if (item.reservedStock < releaseDto.quantity) {
        throw new BadRequestException(appError('STOCK_RESERVATION_INVALID'));
      }

      await this.inventoryModel.findByIdAndUpdate(
        id,
        {
          $inc: { reservedStock: -releaseDto.quantity },
          $set: { lastUpdatedBy: userId ? new Types.ObjectId(userId) : undefined },
          $push: {
            stockHistory: {
              quantity: releaseDto.quantity,
              previousQuantity: item.availableStock,
              newQuantity: item.availableStock + releaseDto.quantity,
              reason: releaseDto.reason,
              notes:
                normalizedReleaseNotes !== undefined && normalizedReleaseNotes.length > 0
                  ? normalizedReleaseNotes
                  : 'Stock released',
              updatedBy: userId ? new Types.ObjectId(userId) : undefined,
              timestamp: new Date(),
            },
          },
        },
        { new: true },
      );

      this.logger.log(`Released ${releaseDto.quantity} units from reservation`);
      return this.findByIdWithLookups(id);
    } catch (error) {
      this.logger.error(
        `Error releasing stock: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async confirmSale(
    id: string,
    confirmDto: ConfirmSaleDto,
    caller: InventoryCaller,
  ): Promise<InventoryItemLean> {
    const { userId } = caller;
    const { quantity, orderId } = confirmDto;
    try {
      const item = await this.itemInScope(id, caller);
      await this.assertOrderOfEstablishment(orderId, item.establishmentId);

      if (item.reservedStock < quantity) {
        throw new BadRequestException(appError('STOCK_RESERVATION_INVALID'));
      }

      const revenue = quantity * item.discountedPrice;

      const mutatedItem = await this.inventoryModel.findByIdAndUpdate(
        id,
        {
          $inc: {
            currentStock: -quantity,
            reservedStock: -quantity,
            totalSold: quantity,
            totalRevenue: revenue,
          },
          $set: { lastUpdatedBy: userId ? new Types.ObjectId(userId) : undefined },
          $push: {
            stockHistory: {
              quantity: -quantity,
              previousQuantity: item.currentStock,
              newQuantity: item.currentStock - quantity,
              reason: StockUpdateReason.SOLD_OUT,
              notes: `Sale confirmed`,
              orderId: new Types.ObjectId(orderId),
              updatedBy: userId ? new Types.ObjectId(userId) : undefined,
              timestamp: new Date(),
            },
          },
        },
        { new: true },
      );

      if (!mutatedItem) {
        throw new NotFoundException(appError('INVENTORY_ITEM_NOT_FOUND'));
      }

      await this.checkAndCreateAlerts(mutatedItem);

      this.logger.log(`Sale confirmed: ${quantity} units for order ${orderId}`);
      return this.findByIdWithLookups(id);
    } catch (error) {
      this.logger.error(
        `Error confirming sale: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * All or nothing: every item is checked, then written, in one transaction.
   * One the caller does not run (403), an unknown id (404), or an item that
   * vanishes between the check and its write (404 on the retry) refuses the
   * whole list, and nothing of it is written.
   */
  async bulkUpdateStock(
    bulkUpdateDto: BulkUpdateStockDto,
    caller: InventoryCaller,
  ): Promise<InventoryItemLean[]> {
    const scope = await this.stockScope(caller);
    // An ObjectId prints as lowercase hex: an existing item named in
    // uppercase is the same item, and must be found as one.
    const itemIds = bulkUpdateDto.inventoryItemIds.map(id => id.toLowerCase());
    const move: StockUpdateDto = {
      quantity: bulkUpdateDto.quantity,
      reason: bulkUpdateDto.reason,
      notes: bulkUpdateDto.notes,
    };
    const session = await this.inventoryModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        const found = await this.inventoryModel
          .find({ _id: { $in: itemIds.map(id => new Types.ObjectId(id)) } })
          .select('establishmentId')
          .session(session)
          .lean<Array<{ _id: Types.ObjectId; establishmentId: Types.ObjectId }>>()
          .exec();
        const establishmentOf = new Map(
          found.map(item => [String(item._id), item.establishmentId]),
        );
        for (const itemId of itemIds) {
          if (!establishmentOf.has(itemId)) {
            throw new NotFoundException(appError('INVENTORY_ITEM_NOT_FOUND'));
          }
          assertInEstablishmentScope(scope, establishmentOf.get(itemId));
        }
        for (const itemId of itemIds) {
          await this.writeStock(itemId, move, caller.userId, session);
        }
      });
    } finally {
      await session.endSession();
    }

    const results = await this.findManyWithLookups(itemIds);
    this.logger.log(`Bulk update completed for ${results.length} items`);
    return results;
  }

  async getInventoryAnalytics(
    caller: InventoryCaller,
    establishmentId?: string,
  ): Promise<Record<string, unknown>> {
    const scope = await this.stockScope(caller, establishmentId);
    try {
      const matchStage = { $match: establishmentScopeMatch(scope) };

      const analytics = await this.inventoryModel.aggregate<InventoryAnalyticsResult>([
        matchStage,
        {
          $group: {
            _id: null,
            totalItems: { $sum: 1 },
            totalStock: { $sum: '$currentStock' },
            totalReservedStock: { $sum: '$reservedStock' },
            totalAvailableStock: { $sum: '$availableStock' },
            totalValue: { $sum: { $multiply: ['$currentStock', '$discountedPrice'] } },
            totalRevenue: { $sum: '$totalRevenue' },
            averageDiscount: { $avg: '$discountPercentage' },
            lowStockItems: {
              $sum: {
                $cond: [{ $lte: ['$currentStock', '$lowStockThreshold'] }, 1, 0],
              },
            },
            outOfStockItems: {
              $sum: {
                $cond: [{ $eq: ['$currentStock', 0] }, 1, 0],
              },
            },
            expiredItems: {
              $sum: {
                $cond: [{ $lt: ['$expiryDate', new Date()] }, 1, 0],
              },
            },
          },
        },
      ]);

      return analytics[0] ?? {};
    } catch (error) {
      this.logger.error(
        `Error generating analytics: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  @Cron(CronSchedule.INVENTORY_HOURLY)
  async checkExpiringItems(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.INVENTORY_HOURLY,
      CronLockTtl.STANDARD,
      async () => {
        await this.runExpiringItemsCheck();
      },
    );
  }

  private async runExpiringItemsCheck(): Promise<void> {
    try {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);

      const expiringItems = await this.inventoryModel
        .find({
          expiryDate: { $lte: tomorrow, $gt: new Date() },
          status: { $ne: InventoryStatus.EXPIRED },
          isActive: true,
        })
        .limit(500);

      for (const item of expiringItems) {
        await this.checkAndCreateAlerts(item, 'EXPIRING_SOON');
      }

      this.logger.log(`Checked ${expiringItems.length} expiring items`);
    } catch (error) {
      this.logger.error(
        `Error checking expiring items: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async updateExpiredItems(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.INVENTORY_DAILY,
      CronLockTtl.STANDARD,
      async () => {
        await this.runExpiredItemsUpdate();
      },
    );
  }

  private async runExpiredItemsUpdate(): Promise<void> {
    try {
      // ✅ FIX: Use aggregation pipeline update to reference document fields
      // Cannot use '$currentStock' in regular update - must use pipeline syntax
      const result = await this.inventoryModel.updateMany(
        {
          expiryDate: { $lt: new Date() },
          status: { $ne: InventoryStatus.EXPIRED },
        },
        [
          {
            $set: {
              status: InventoryStatus.EXPIRED,
              stockHistory: {
                $concatArrays: [
                  { $ifNull: ['$stockHistory', []] },
                  [
                    {
                      quantity: 0,
                      previousQuantity: '$currentStock',
                      newQuantity: '$currentStock',
                      reason: StockUpdateReason.EXPIRED,
                      notes: 'Automatically marked as expired',
                      timestamp: new Date(),
                    },
                  ],
                ],
              },
            },
          },
        ],
      );

      this.logger.log(`Updated ${result.modifiedCount} expired items`);
    } catch (error) {
      this.logger.error(
        `Error updating expired items: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Reusable $lookup stages for offer and establishment joins.
   * Paginate first, then join on the small result set.
   */
  private getOfferLookupStages(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'offers',
          let: { offerObjId: '$offerId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$offerObjId'] } } },
            { $project: { _id: 1, name: 1, description: 1, images: 1 } },
          ],
          as: 'offerId',
        },
      },
      { $unwind: { path: '$offerId', preserveNullAndEmptyArrays: true } },
    ];
  }

  private getEstablishmentLookupStages(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'establishments',
          let: { estObjId: '$establishmentId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$estObjId'] } } },
            { $project: { _id: 1, name: 1, address: 1 } },
          ],
          as: 'establishmentId',
        },
      },
      { $unwind: { path: '$establishmentId', preserveNullAndEmptyArrays: true } },
    ];
  }

  /**
   * Aggregate lookup for a single inventory item by ID.
   * Used after mutations (two-step pattern) and for API read endpoints.
   */
  private async findByIdWithLookups(id: string): Promise<InventoryItemLean> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const [item] = await this.inventoryModel.aggregate<InventoryItemLean>([
      { $match: { _id: new Types.ObjectId(id) } },
      { $limit: 1 },
      ...this.getOfferLookupStages(),
      ...this.getEstablishmentLookupStages(),
    ]);

    if (!item) {
      throw new NotFoundException(appError('INVENTORY_ITEM_NOT_FOUND'));
    }

    return item;
  }

  /**
   * `findByIdWithLookups` for a list, in one aggregate: the items in the
   * order of `ids` (lowercase hex), one entry per id as given.
   */
  private async findManyWithLookups(ids: readonly string[]): Promise<InventoryItemLean[]> {
    const items = await this.inventoryModel.aggregate<InventoryItemLean>([
      { $match: { _id: { $in: ids.map(id => new Types.ObjectId(id)) } } },
      ...this.getOfferLookupStages(),
      ...this.getEstablishmentLookupStages(),
    ]);
    const byId = new Map(items.map(item => [String(item._id), item]));
    return ids.flatMap(id => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
  }

  private async checkAndCreateAlerts(
    item: InventoryItemDocument,
    alertType?: string,
    session?: ClientSession,
  ): Promise<void> {
    const alerts: StockAlert[] = [];

    // Low stock alert
    if (item.currentStock <= item.lowStockThreshold && item.currentStock > 0) {
      alerts.push({
        type: 'LOW_STOCK',
        threshold: item.lowStockThreshold,
        currentLevel: item.currentStock,
        message: `Low stock alert: Only ${item.currentStock} items remaining`,
        createdAt: new Date(),
        acknowledged: false,
      });
    }

    // Out of stock alert
    if (item.currentStock === 0) {
      alerts.push({
        type: 'OUT_OF_STOCK',
        threshold: 0,
        currentLevel: item.currentStock,
        message: 'Item is out of stock',
        createdAt: new Date(),
        acknowledged: false,
      });
    }

    // Expiring soon alert
    if (alertType === 'EXPIRING_SOON') {
      alerts.push({
        type: 'EXPIRING_SOON',
        threshold: 1,
        currentLevel: Math.ceil((item.expiryDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)),
        message: `Item expiring soon: ${item.expiryDate.toLocaleDateString()}`,
        createdAt: new Date(),
        acknowledged: false,
      });
    }

    if (alerts.length > 0) {
      await this.inventoryModel.findByIdAndUpdate(
        item._id,
        { $push: { alerts: { $each: alerts } } },
        { session: session ?? null },
      );
    }
  }
}
