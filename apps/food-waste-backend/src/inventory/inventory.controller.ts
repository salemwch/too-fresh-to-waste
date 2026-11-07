import { UserRole } from '@foodwaste/shared';
import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Body,
  NotImplementedException,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GetUser, type AuthUser } from '../common/decorators/get-user.decorator';
import { appError } from '../common/errors/app-error';
import { Roles } from '../common/decorators/roles.decorator';

import {
  CreateInventoryItemDto,
  UpdateInventoryItemDto,
  StockUpdateDto,
  ReserveStockDto,
  ReleaseStockDto,
  BulkUpdateStockDto,
  ConfirmSaleDto,
  InventoryFiltersDto,
  AcknowledgeAlertDto,
} from './dto/inventory.dto';
import { InventoryService } from './inventory.service';
import { ObjectIdParam, ObjectIdQuery } from '../common/pipes/object-id.pipe';

/**
 * Who runs stock: an establishment's owner, its location manager, an
 * administrator. Each route is then held to the caller's establishments by
 * the service (`resolveEstablishmentScope`).
 * No MODERATOR, on purpose (least privilege): stock is not moderation work.
 */
const STOCK_ROLES = [UserRole.MERCHANT, UserRole.LOCATION_MANAGER, UserRole.ADMIN] as const;

@ApiTags('Inventory')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Create inventory item' })
  @ApiResponse({ status: 201, description: 'Inventory item created successfully' })
  @ApiResponse({ status: 400, description: 'The offer belongs to another establishment' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  @ApiResponse({ status: 404, description: 'Establishment or offer not found' })
  async createInventoryItem(@Body() createDto: CreateInventoryItemDto, @GetUser() user: AuthUser) {
    const result = await this.inventoryService.createInventoryItem(createDto, user);
    return result;
  }

  @Get()
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get inventory items with filters' })
  @ApiResponse({ status: 200, description: 'Inventory items retrieved successfully' })
  @ApiResponse({ status: 403, description: 'An establishment the caller does not run' })
  async getInventoryItems(@Query() filters: InventoryFiltersDto, @GetUser() user: AuthUser) {
    const result = await this.inventoryService.getInventoryItems(filters, user);
    return result;
  }

  @Get(':id')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get inventory item by ID' })
  @ApiResponse({ status: 200, description: 'Inventory item retrieved successfully' })
  @ApiResponse({ status: 403, description: 'An item of an establishment the caller does not run' })
  @ApiResponse({ status: 404, description: 'Inventory item not found' })
  async getInventoryItem(@ObjectIdParam('id') id: string, @GetUser() user: AuthUser) {
    const result = await this.inventoryService.getInventoryItem(id, user);
    return result;
  }

  @Put(':id')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Update inventory item' })
  @ApiResponse({ status: 200, description: 'Inventory item updated successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  @ApiResponse({ status: 404, description: 'Inventory item not found' })
  updateInventoryItem(
    @ObjectIdParam('id') _id: string,
    @Body() _updateDto: UpdateInventoryItemDto,
    @GetUser() _user: AuthUser,
  ) {
    // Never implemented, and no client calls it: say so (501), not a 500.
    throw new NotImplementedException(appError('NOT_IMPLEMENTED'));
  }

  @Patch(':id/stock')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Update stock quantity' })
  @ApiResponse({ status: 200, description: 'Stock updated successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  @ApiResponse({ status: 404, description: 'Inventory item not found' })
  async updateStock(
    @ObjectIdParam('id') id: string,
    @Body() updateDto: StockUpdateDto,
    @GetUser() user: AuthUser,
  ) {
    const result = await this.inventoryService.updateStock(id, updateDto, user);
    return result;
  }

  @Post(':id/reserve')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER, ...STOCK_ROLES)
  @ApiOperation({ summary: 'Reserve stock for order' })
  @ApiResponse({ status: 200, description: 'Stock reserved successfully' })
  @ApiResponse({ status: 400, description: 'Insufficient available stock' })
  @ApiResponse({ status: 404, description: 'Inventory item not found' })
  async reserveStock(
    @ObjectIdParam('id') id: string,
    @Body() reserveDto: ReserveStockDto,
    @GetUser() user: AuthUser,
  ) {
    const result = await this.inventoryService.reserveStock(id, reserveDto, user);
    return result;
  }

  @Post(':id/release')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Release reserved stock' })
  @ApiResponse({ status: 200, description: 'Stock released successfully' })
  @ApiResponse({ status: 400, description: 'Cannot release more stock than reserved' })
  @ApiResponse({ status: 404, description: 'Inventory item not found' })
  async releaseStock(
    @ObjectIdParam('id') id: string,
    @Body() releaseDto: ReleaseStockDto,
    @GetUser() user: AuthUser,
  ) {
    const result = await this.inventoryService.releaseStock(id, releaseDto, user);
    return result;
  }

  @Post(':id/confirm-sale')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Confirm sale and update stock' })
  @ApiResponse({ status: 200, description: 'Sale confirmed successfully' })
  @ApiResponse({
    status: 400,
    description: 'Not a whole quantity, insufficient reserved stock, or an order of another point',
  })
  @ApiResponse({ status: 404, description: 'Inventory item or order not found' })
  async confirmSale(
    @ObjectIdParam('id') id: string,
    @Body() confirmDto: ConfirmSaleDto,
    @GetUser() user: AuthUser,
  ) {
    const result = await this.inventoryService.confirmSale(id, confirmDto, user);
    return result;
  }

  @Post('bulk-update')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Bulk update stock for multiple items' })
  @ApiResponse({ status: 200, description: 'Bulk update completed successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  async bulkUpdateStock(@Body() bulkUpdateDto: BulkUpdateStockDto, @GetUser() user: AuthUser) {
    const result = await this.inventoryService.bulkUpdateStock(bulkUpdateDto, user);
    return result;
  }

  @Get('analytics/overview')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get inventory analytics overview' })
  @ApiResponse({ status: 200, description: 'Analytics retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  @ApiQuery({ name: 'establishmentId', required: false })
  async getInventoryAnalytics(
    @GetUser() user: AuthUser,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
  ) {
    const result = await this.inventoryService.getInventoryAnalytics(user, establishmentId);
    return result;
  }

  @Get('alerts/active')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get active inventory alerts' })
  @ApiResponse({ status: 200, description: 'Active alerts retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  async getActiveAlerts(
    @GetUser() user: AuthUser,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
  ) {
    const filters: InventoryFiltersDto = {
      establishmentId,
      page: 1,
      limit: 100,
      sortBy: '-createdAt',
    };
    const result = await this.inventoryService.getInventoryItems(filters, user);

    // Extract items with unacknowledged alerts
    const itemsWithAlerts = result.items.filter(item =>
      item.alerts?.some(alert => !alert.acknowledged),
    );

    return {
      alerts: itemsWithAlerts.flatMap(item =>
        item.alerts
          .filter(alert => !alert.acknowledged)
          .map(alert => ({
            ...alert,
            itemId: item._id,
            itemName: item.name,
            establishmentId: item.establishmentId,
          })),
      ),
      totalItems: itemsWithAlerts.length,
    };
  }

  @Post('alerts/:alertId/acknowledge')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Acknowledge inventory alert' })
  @ApiResponse({ status: 200, description: 'Alert acknowledged successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  acknowledgeAlert(
    @ObjectIdParam('alertId') _alertId: string,
    @Body() _acknowledgeDto: AcknowledgeAlertDto,
    @GetUser() _user: AuthUser,
  ) {
    // Never implemented, and no client calls it: say so (501), not a 500.
    throw new NotImplementedException(appError('NOT_IMPLEMENTED'));
  }

  @Get('reports/low-stock')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get low stock report' })
  @ApiResponse({ status: 200, description: 'Low stock report generated successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  async getLowStockReport(
    @GetUser() user: AuthUser,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
  ) {
    const filters: InventoryFiltersDto = {
      establishmentId,
      lowStock: true,
      page: 1,
      limit: 100,
      sortBy: 'currentStock',
    };
    const result = await this.inventoryService.getInventoryItems(filters, user);
    return result;
  }

  @Get('reports/expiring')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get expiring items report' })
  @ApiResponse({ status: 200, description: 'Expiring items report generated successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  @ApiQuery({
    name: 'days',
    required: false,
    description: 'Number of days ahead to check (default: 3)',
  })
  async getExpiringItemsReport(
    @GetUser() user: AuthUser,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
    @Query('days') days?: number,
  ) {
    const filters: InventoryFiltersDto = {
      establishmentId,
      expiringSoon: true,
      expiringInDays: days ?? 3,
      page: 1,
      limit: 100,
      sortBy: 'expiryDate',
    };
    const result = await this.inventoryService.getInventoryItems(filters, user);
    return result;
  }

  @Get(':id/history')
  @UseGuards(RolesGuard)
  @Roles(...STOCK_ROLES)
  @ApiOperation({ summary: 'Get stock movement history for item' })
  @ApiResponse({ status: 200, description: 'Stock history retrieved successfully' })
  @ApiResponse({ status: 403, description: 'Forbidden - Establishment or Admin role required' })
  @ApiResponse({ status: 404, description: 'Inventory item not found' })
  async getStockHistory(@ObjectIdParam('id') id: string, @GetUser() user: AuthUser) {
    const item = await this.inventoryService.getInventoryItem(id, user);
    return {
      itemId: item._id,
      itemName: item.name,
      stockHistory: item.stockHistory.sort(
        (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
      ),
    };
  }
}
