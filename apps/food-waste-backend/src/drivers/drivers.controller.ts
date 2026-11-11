import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';

import { UserRole } from '@foodwaste/shared';
import { ApiResponse } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { DriversService } from './drivers.service';
import { AvailableOrdersQueryDto } from './dto/available-orders-query.dto';
import { FailDeliveryDto, MarkDeliveredDto } from './dto/driver-cash.dto';
import { CreateDriverReportDto } from './dto/driver-report.dto';
import { DriverReportDto } from './dto/driver-report-response.dto';
import { DriverOrderViewInterceptor } from './interceptors/driver-order-view.interceptor';
import { OrderHistoryQueryDto } from './dto/order-history-query.dto';
import { UnassignOrderDto } from './dto/unassign-order.dto';
import { UpdateDriverLocationDto } from './dto/update-driver-location.dto';
import { UpdateOnlineStatusDto } from './dto/update-online-status.dto';
import { AppVersionGuard } from '../common/guards/app-version.guard';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { DriverReportsService } from './services/driver-reports.service';

@Controller('drivers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.DRIVER)
// No response leaves with an order's pickup code or QR code: the driver types
// the customer's code at the door, so he must never be able to read it.
@UseInterceptors(DriverOrderViewInterceptor)
export class DriversController {
  constructor(
    private readonly driversService: DriversService,
    private readonly driverReports: DriverReportsService,
  ) {}

  // ── Availability ──────────────────────────────────────────────────────────

  @Get('me')
  async getProfile(@GetUser('id') driverId: string) {
    const result = await this.driversService.getProfile(driverId);
    return result;
  }

  @Patch('status')
  async setOnlineStatus(@GetUser('id') driverId: string, @Body() dto: UpdateOnlineStatusDto) {
    const result = await this.driversService.setOnlineStatus(driverId, dto.isOnline);
    return result;
  }

  /**
   * Location heartbeat. 204 rather than echoing the profile back — the app
   * calls this on a timer and has no use for the response body.
   */
  @Post('location')
  @HttpCode(HttpStatus.NO_CONTENT)
  async updateLocation(
    @GetUser('id') driverId: string,
    @Body() dto: UpdateDriverLocationDto,
  ): Promise<void> {
    await this.driversService.updateLocation(driverId, dto.lat, dto.lng);
  }

  // ── Order pool ────────────────────────────────────────────────────────────

  @Get('orders/available')
  async getAvailableOrders(
    @Query() query: AvailableOrdersQueryDto,
    @GetUser('id') driverId: string,
  ) {
    const result = await this.driversService.getAvailableOrders(query, driverId);
    return result;
  }

  /** Declared before ':id' routes so 'active' is not swallowed as an order id. */
  @Get('orders/active')
  async getActiveOrder(@GetUser('id') driverId: string) {
    const result = await this.driversService.getActiveOrder(driverId);
    return result;
  }

  @Get('orders/history')
  async getOrderHistory(@GetUser('id') driverId: string, @Query() query: OrderHistoryQueryDto) {
    const result = await this.driversService.getOrderHistory(driverId, query);
    return result;
  }

  @Get('earnings')
  async getEarnings(@GetUser('id') driverId: string) {
    const result = await this.driversService.getEarningsSummary(driverId);
    return result;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  @Post('orders/:id/accept')
  async acceptOrder(@ObjectIdParam('id') orderId: string, @GetUser('id') driverId: string) {
    const result = await this.driversService.acceptOrder(orderId, driverId);
    return result;
  }

  @Post('orders/:id/pickup')
  async markPickedUp(@ObjectIdParam('id') orderId: string, @GetUser('id') driverId: string) {
    const result = await this.driversService.markPickedUp(orderId, driverId);
    return result;
  }

  /**
   * 200, not 201: nothing is created, and a repeat by this driver answers the
   * same. AppVersionGuard: a driver app from before the door code sends only a
   * cash amount, so it gets the update prompt, not a validation error.
   */
  @Post('orders/:id/deliver')
  @UseGuards(AppVersionGuard)
  @HttpCode(HttpStatus.OK)
  async markDelivered(
    @ObjectIdParam('id') orderId: string,
    @GetUser('id') driverId: string,
    @Body() dto: MarkDeliveredDto,
  ) {
    const result = await this.driversService.markDelivered(orderId, driverId, dto.deliveryCode);
    return result;
  }

  /** The delivery failed after the driver paid the merchant. Reason required. */
  @Post('orders/:id/fail')
  async failDelivery(
    @ObjectIdParam('id') orderId: string,
    @GetUser('id') driverId: string,
    @Body() dto: FailDeliveryDto,
  ) {
    const result = await this.driversService.failDelivery(orderId, driverId, {
      reason: dto.reason,
      recovery: dto.recovery,
      ...(dto.notes ? { notes: dto.notes } : {}),
      // Both or neither (FailDeliveryDto); an older app sends neither.
      ...(dto.lat !== undefined && dto.lng !== undefined
        ? {
            position: {
              lat: dto.lat,
              lng: dto.lng,
              ...(dto.accuracyMeters !== undefined ? { accuracyMeters: dto.accuracyMeters } : {}),
            },
          }
        : {}),
    });
    return result;
  }

  /**
   * A problem on the delivery that does not end it (the customer does not
   * answer, the store is closed...), with where the driver is. From accept to
   * finish; the order is never changed. `fail` is the separate action that
   * ends a delivery.
   */
  @Post('orders/:id/reports')
  @ApiResponse({
    status: 201,
    description:
      'Report stored. A repeat with the same clientReportId answers 201 with the report ' +
      'already stored, unchanged.',
    type: DriverReportDto,
  })
  @ApiResponse({ status: 404, description: 'DRIVER_ORDER_NOT_YOURS' })
  @ApiResponse({
    status: 409,
    description:
      'DRIVER_REPORT_LIMIT_REACHED, or DRIVER_REPORT_ID_REUSED (the id names a report on another order)',
  })
  async createReport(
    @ObjectIdParam('id') orderId: string,
    @GetUser('id') driverId: string,
    @Body() dto: CreateDriverReportDto,
  ): Promise<DriverReportDto> {
    const result = await this.driverReports.create(orderId, driverId, {
      clientReportId: dto.clientReportId,
      reason: dto.reason,
      lat: dto.lat,
      lng: dto.lng,
      ...(dto.note !== undefined ? { note: dto.note } : {}),
      ...(dto.accuracyMeters !== undefined ? { accuracyMeters: dto.accuracyMeters } : {}),
    });
    return result;
  }

  // ── Cash ──────────────────────────────────────────────────────────────────

  /** Float held, what the driver owes TFTW, what TFTW owes the driver. */
  @Get('cash')
  async getCashSummary(@GetUser('id') driverId: string) {
    const result = await this.driversService.getCashSummary(driverId);
    return result;
  }

  @Post('orders/:id/unassign')
  async unassignOrder(
    @ObjectIdParam('id') orderId: string,
    @GetUser('id') driverId: string,
    @Body() dto: UnassignOrderDto,
  ) {
    const result = await this.driversService.unassignOrder(orderId, driverId, dto.reason);
    return result;
  }
}
