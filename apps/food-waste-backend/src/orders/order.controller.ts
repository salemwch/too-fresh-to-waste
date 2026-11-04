import { UserRole } from '@foodwaste/shared';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Delete,
  Query,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  DefaultValuePipe,
  BadRequestException,
  UseFilters,
  Inject,
  forwardRef,
  Headers,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiBody,
  ApiHeader,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { plainToInstance } from 'class-transformer';
import * as QRCode from 'qrcode';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser, AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AppVersionGuard } from '../common/guards/app-version.guard';
import { QueryComplexityGuard, QueryComplexity } from '../common/guards/query-complexity.guard';
import { UserThrottlerGuard } from '../common/guards/user-throttler.guard';
import { AppLoggerService } from '../common/services/logger.service';
import { perfLog, perfStart } from '../common/utils/perf-log.util';
import { QueryOptimizer } from '../common/utils/query-optimization.util';
import { MerchantSalesQueryDto } from '../merchant-sales/dto/merchant-sales-query.dto';
import { orderEarningsFor } from '../merchant-sales/merchant-sales.expressions';
import { MerchantSalesService } from '../merchant-sales/merchant-sales.service';
import { SALES_PERIODS, resolveSalesPeriod } from '../merchant-sales/merchant-sales.period';
import { salesScopeForRequest } from '../merchant-sales/merchant-sales.scope';
import type {
  MerchantSalesChart,
  MerchantSalesSummary,
} from '../merchant-sales/merchant-sales.types';
import { KonnectOrderService } from '../payments/services/konnect-order.service';
import { UnpaidOrderService } from '../payments/services/unpaid-order.service';

import {
  CreateOrderDto,
  ConfirmPickupDto,
  UpdateOrderStatusDto,
  CancelOrderDto,
  OrderQueryDto,
} from './DTO/create-order.dto';
import { CheckPaymentDto } from './DTO/check-payment.dto';
import { ApproveExpirationDto, ApprovePickupExtensionDto } from './DTO/order-approval.dto';
import { OrderStatsQueryDto } from './DTO/order-stats-query.dto';
import { ConsumerOrderResponseDto, MerchantOrderResponseDto } from './DTO/order-response.dto';
import { OrderExceptionFilter } from './filters/order-exception.filter';
import { PickupThrottlerGuard } from './guards/pickup-throttler.guard';
import { OrdersService, OrderStatsResponse, CustomerLocationResponse } from './order.service';
import { OrderStatus } from './schemas/order.schema';
import { toConsumerOrderView } from './utils/consumer-order-view';
import { toMerchantOrderView } from './utils/merchant-order-view';
import { IDEMPOTENCY_KEY_HEADER, parseIdempotencyKey } from './utils/order-idempotency.util';

import { strictValidation } from '../common/pipes/validation-pipes';

import { appError } from '../common/errors';
import { ObjectIdParam, ObjectIdQuery } from '../common/pipes/object-id.pipe';

/** Converts a Mongoose document to a primitive-only plain object.
 *  plainToInstance (class-transformer) constructs new instances for any class-typed
 *  value it encounters — e.g. ObjectId instances silently become freshly generated IDs.
 *  JSON.stringify triggers ObjectId.toJSON() → hex string, Date.toJSON() → ISO string,
 *  and JSON.parse returns a pure primitive object.  This is exactly what both
 *  plainToInstance and the eventual HTTP serialisation expect. */
const toPlain = (doc: unknown): unknown => JSON.parse(JSON.stringify(doc));

@ApiTags('Orders')
@ApiBearerAuth('JWT-auth')
@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly logger: AppLoggerService,
    @Inject(forwardRef(() => KonnectOrderService))
    private readonly konnectOrderService: KonnectOrderService,
    private readonly merchantSalesService: MerchantSalesService,
    @Inject(forwardRef(() => UnpaidOrderService))
    private readonly unpaidOrders: UnpaidOrderService,
  ) {}

  /**
   * MERCHANT and LOCATION_MANAGER get the delivery-money-stripped view;
   * ADMIN keeps the full object. Several routes below return a raw
   * order/receipt object with no DTO in between (no `MerchantOrderResponseDto`
   * / `ConsumerOrderResponseDto` to fall back on for the exclusion), so the
   * strip has to happen at this layer.
   *
   * Defence in depth: `order.commission` is the merchant's private commission
   * ledger (global constraint - never reaches a CONSUMER or DRIVER). Every
   * role that is not MERCHANT, LOCATION_MANAGER or ADMIN has it removed here
   * even though today's callers only ever opt it into the projection for
   * those three roles (`OrdersService.findById`'s `includeCommission`) - so a
   * future opt-in mistake on the read side still cannot leak it on the way
   * out.
   *
   * Every other role also loses `pickupDetails.pickupCode`, and the customer
   * of a delivery order gets its code as `deliveryCode` (toConsumerOrderView).
   */
  private forRole<T extends object>(user: AuthUser, order: T, shopSide = true): T {
    if (shopSide && (user.role === UserRole.MERCHANT || user.role === UserRole.LOCATION_MANAGER)) {
      return toMerchantOrderView(order) as T;
    }
    if (shopSide && user.role === UserRole.ADMIN) {
      return order;
    }
    const view = { ...(order as Record<string, unknown>) };
    delete view['commission'];
    return toConsumerOrderView(view, user) as T;
  }

  /**
   * Whether the caller reads this order from the shop side
   * (`OrdersService.handlesOrder`: an admin, its merchant, a location manager
   * of its point). Decided by the relationship, never the role alone: a
   * merchant or a manager reading an order they placed as a customer gets the
   * customer's view - no commission, no earnings, no pickup code.
   */
  private readsAsShop(
    user: AuthUser,
    order: Parameters<typeof OrdersService.handlesOrder>[0],
  ): boolean {
    return OrdersService.handlesOrder(order, user.userId, user.role, user.assignedEstablishmentId);
  }

  @ApiOperation({
    summary: 'Create a new order',
    description: 'Consumer endpoint to create an order for a surplus food offer',
  })
  @ApiBody({
    type: CreateOrderDto,
    description: 'Order details including offer ID, quantity, and pickup preferences',
  })
  @ApiResponse({
    status: 201,
    description: 'Order created, or the earlier order for this Idempotency-Key',
  })
  @ApiResponse({ status: 400, description: 'Invalid order data or offer unavailable' })
  @ApiResponse({ status: 401, description: 'Unauthorized - Consumer access required' })
  @ApiResponse({ status: 409, description: 'Idempotency-Key already used for a different order' })
  @ApiResponse({ status: 429, description: 'Too many order attempts' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'One value per checkout attempt, reused on every retry of it (16-128 of A-Z a-z 0-9 _ -). A retry returns the order the first attempt created.',
  })
  @Post()
  @UseFilters(OrderExceptionFilter)
  @UseGuards(AppVersionGuard, JwtAuthGuard, RolesGuard, UserThrottlerGuard)
  @Roles(UserRole.CONSUMER)
  // An abuse limit, not the duplicate guard: Idempotency-Key is that. It counts
  // attempts (a sold-out or invalid one included, as the guard runs first), so
  // it must leave room for a customer who is refused and picks another bag.
  // It was 1 per 5s, which rejected a second tap the app had already let
  // through after its own 2s guard.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() createOrderDto: CreateOrderDto,
    @Request() req: AuthenticatedRequest,
    @Headers(IDEMPOTENCY_KEY_HEADER) rawIdempotencyKey?: string,
  ) {
    const t0 = perfStart();

    const { order, replayed } = await this.ordersService.createIdempotent(
      createOrderDto,
      req.user.userId,
      parseIdempotencyKey(rawIdempotencyKey),
    );
    const tOrder = perfStart();
    perfLog(m => this.logger.log(m), 'ordersService.create', t0, replayed ? 'replayed' : 'new');

    let payUrl: string | undefined;
    if (createOrderDto.paymentMethod === 'online') {
      const customer = order.customerId as {
        firstName?: string;
        lastName?: string;
        email?: string;
      };
      const payer = {
        firstName: customer.firstName ?? '',
        lastName: customer.lastName ?? '',
        email: customer.email ?? req.user.email,
      };
      if (!replayed) {
        const payment = await this.konnectOrderService.initOrderPayment(order, payer);
        payUrl = payment.payUrl;
      } else if (order.status === OrderStatus.PENDING_PAYMENT) {
        // The same order again: reuse its live payment session (or open a
        // fresh attempt on it) rather than a second payment for one order.
        const payment = await this.konnectOrderService.createRetrySession(order, payer);
        payUrl = payment.payUrl;
      }
      perfLog(m => this.logger.log(m), 'initOrderPayment', tOrder);
    }

    const tSer = perfStart();
    const plain = toPlain(order) as Record<string, unknown>;
    if (payUrl) {
      plain['payUrl'] = payUrl;
    }
    const data = plainToInstance(ConsumerOrderResponseDto, toConsumerOrderView(plain, req.user), {
      excludeExtraneousValues: true,
    });
    perfLog(m => this.logger.log(m), 'serialization', tSer);
    perfLog(
      m => this.logger.log(m),
      'POST /orders total',
      t0,
      `payment=${createOrderDto.paymentMethod}`,
    );

    return {
      message: 'Order created successfully',
      data,
    };
  }

  @ApiOperation({
    summary: 'Get all orders with filters',
    description:
      'Retrieve paginated and filtered list of orders. Filters available based on user role.',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number (default: 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Results per page (default: 10, max: 50)',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    type: String,
    description: 'Filter by order status',
  })
  @ApiResponse({ status: 200, description: 'Orders retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Get()
  @UseGuards(QueryComplexityGuard)
  @QueryComplexity({ maxNestingDepth: 2, maxOrConditions: 5, maxRegexConditions: 2 })
  async findAll(
    @Query(strictValidation()) filters: OrderQueryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    this.logger.log(`Controller - User: ${JSON.stringify(req.user)}`, 'OrderController');
    this.logger.log(`Controller - Filters: ${JSON.stringify(filters)}`, 'OrderController');

    const page = filters.page ?? 1;
    const limit = filters.limit ?? 10;

    const result = await this.ordersService.findAll(
      page,
      limit,
      filters,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );

    // This route has no @Roles guard - any authenticated caller reaches it,
    // including MERCHANT (scoped to their own orders by buildQuery) and
    // LOCATION_MANAGER (scoped to their assigned establishment, none without
    // one). Returns raw lean orders with no DTO, so the delivery-money strip
    // must happen here.
    const data =
      req.user.role === UserRole.MERCHANT || req.user.role === UserRole.LOCATION_MANAGER
        ? result.orders.map(o => toMerchantOrderView(o as unknown as Record<string, unknown>))
        : result.orders;

    return {
      statusCode: HttpStatus.OK,
      message:
        result.orders.length > 0
          ? 'Orders retrieved successfully'
          : 'No orders found matching the criteria',
      data,
      meta: QueryOptimizer.getPaginationMeta(result.total, page, limit),
    };
  }

  @ApiOperation({
    summary: 'Get my orders as consumer',
    description: 'Retrieve paginated list of orders placed by the authenticated consumer',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number (default: 1). Ignored when cursor is provided.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Results per page (default: 10, max: 50)',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description:
      'ISO date cursor for cursor-based pagination. When provided, returns orders created before this timestamp.',
  })
  @ApiResponse({ status: 200, description: 'Orders retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized - Consumer access required' })
  @Get('my-orders')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER)
  async getMyOrders(
    @Request() req: AuthenticatedRequest,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('cursor') cursor?: string,
  ) {
    if (limit > 50) {
      throw new BadRequestException(appError('LIMIT_TOO_HIGH'));
    }

    if (cursor) {
      const result = await this.ordersService.findByCustomerCursor(req.user.userId, limit, cursor);

      return {
        statusCode: HttpStatus.OK,
        message: 'Your orders retrieved successfully',
        data: result.orders.map(o =>
          plainToInstance(ConsumerOrderResponseDto, toPlain(o), { excludeExtraneousValues: true }),
        ),
        meta: { limit, hasMore: result.hasMore, nextCursor: result.nextCursor },
      };
    }

    const result = await this.ordersService.findByCustomer(req.user.userId, page, limit);

    return {
      statusCode: HttpStatus.OK,
      message: 'Your orders retrieved successfully',
      data: result.orders.map(o =>
        plainToInstance(ConsumerOrderResponseDto, toPlain(o), { excludeExtraneousValues: true }),
      ),
      meta: QueryOptimizer.getPaginationMeta(result.total, page, limit),
    };
  }

  @ApiOperation({
    summary: 'Get my orders as merchant',
    description: "Retrieve paginated list of orders for the authenticated merchant's establishment",
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number (default: 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Results per page (default: 10, max: 50)',
  })
  @ApiQuery({
    name: 'establishmentId',
    required: false,
    type: String,
    description:
      'Filter by establishment ID (enterprise owners only; ignored for location managers)',
  })
  @ApiResponse({ status: 200, description: 'Merchant orders retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized - Merchant access required' })
  @Get('merchant-orders')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async getMerchantOrders(
    @Request() req: AuthenticatedRequest,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
  ) {
    if (limit > 50) {
      throw new BadRequestException(appError('LIMIT_TOO_HIGH'));
    }

    // Location managers can only see their assigned establishment
    const effectiveEstablishmentId =
      (req.user as { role?: string; assignedEstablishmentId?: string }).role === 'location_manager'
        ? (req.user as { assignedEstablishmentId?: string }).assignedEstablishmentId
        : establishmentId;

    const result = await this.ordersService.findByMerchant(
      req.user.userId,
      page,
      limit,
      effectiveEstablishmentId,
      req.user.role as UserRole,
      req.user.assignedEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Your merchant orders retrieved successfully',
      // This route serves MERCHANT and LOCATION_MANAGER only (never ADMIN),
      // so the money view applies unconditionally.
      data: result.orders.map(o =>
        plainToInstance(
          MerchantOrderResponseDto,
          toMerchantOrderView(toPlain(o) as Record<string, unknown>),
          { excludeExtraneousValues: true },
        ),
      ),
      meta: QueryOptimizer.getPaginationMeta(result.total, page, limit),
    };
  }

  @ApiOperation({
    summary: 'Get order statistics',
    description: 'Retrieve order statistics and analytics for admin or merchant',
  })
  @ApiQuery({
    name: 'startDate',
    required: false,
    type: String,
    description: 'ISO 8601 date — filter orders from this date (e.g. 2025-06-01T00:00:00.000Z)',
  })
  @ApiQuery({
    name: 'establishmentId',
    required: false,
    type: String,
    description: 'Filter stats to a specific establishment (merchants only)',
  })
  @ApiQuery({
    name: 'period',
    required: false,
    enum: SALES_PERIODS,
    description:
      'Resolved server-side in Africa/Tunis, same clock as the earnings summary/chart. ' +
      "Wins over `startDate` when both are sent. Default: `startDate`'s own behaviour (or all-time).",
  })
  @ApiResponse({ status: 200, description: 'Order statistics retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized - Admin or Merchant access required' })
  @Get('stats')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async getOrderStats(
    @Request() req: AuthenticatedRequest,
    @Query(strictValidation()) query: OrderStatsQueryDto,
  ): Promise<{
    statusCode: number;
    message: string;
    data: OrderStatsResponse;
  }> {
    // `period` wins over `startDate` when both are sent - resolved on the
    // server, in Africa/Tunis, via the same `resolveSalesPeriod` as the
    // earnings summary/chart. The KPI cards filter by `createdAt`, not by
    // the commission moment; the two populations overlap but are not equal.
    // `startDate`'s own behaviour (including its all-time default) is
    // unchanged when `period` is absent.
    const startDate = query.period
      ? (resolveSalesPeriod(query.period, new Date()).from ?? undefined)
      : query.startDate
        ? new Date(query.startDate)
        : undefined;
    const effectiveEstablishmentId =
      req.user.role === UserRole.LOCATION_MANAGER
        ? req.user.assignedEstablishmentId
        : query.establishmentId;

    const stats = await this.ordersService.getOrderStats(
      req.user.userId,
      req.user.role,
      startDate,
      effectiveEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Order statistics retrieved successfully',
      data: stats,
    };
  }

  @ApiOperation({ summary: 'Merchant earnings for a period, cash and online together' })
  @ApiQuery({ name: 'period', required: false, enum: SALES_PERIODS, description: 'Default: month' })
  @ApiQuery({
    name: 'establishmentId',
    required: false,
    type: String,
    description: 'Scope to one establishment (merchants only)',
  })
  @ApiResponse({ status: 200, description: 'Earnings summary' })
  @Get('merchant-sales-summary')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async getMerchantSalesSummary(
    @Request() req: AuthenticatedRequest,
    @Query(strictValidation()) query: MerchantSalesQueryDto,
  ): Promise<{ statusCode: number; message: string; data: MerchantSalesSummary }> {
    const data = await this.merchantSalesService.summary(
      this.salesScope(req, query),
      query.period ?? 'month',
    );
    return { statusCode: HttpStatus.OK, message: 'Earnings summary retrieved successfully', data };
  }

  @ApiOperation({ summary: 'Merchant earnings per hour, day or month for a period' })
  @ApiQuery({ name: 'period', required: false, enum: SALES_PERIODS, description: 'Default: month' })
  @ApiQuery({
    name: 'establishmentId',
    required: false,
    type: String,
    description: 'Scope to one establishment (merchants only)',
  })
  @ApiResponse({ status: 200, description: 'Earnings chart' })
  @Get('merchant-sales-chart')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async getMerchantSalesChart(
    @Request() req: AuthenticatedRequest,
    @Query(strictValidation()) query: MerchantSalesQueryDto,
  ): Promise<{ statusCode: number; message: string; data: MerchantSalesChart }> {
    const data = await this.merchantSalesService.chart(
      this.salesScope(req, query),
      query.period ?? 'month',
    );
    return { statusCode: HttpStatus.OK, message: 'Earnings chart retrieved successfully', data };
  }

  /** A location manager is pinned to their assignment, whatever they ask for. */
  private salesScope(req: AuthenticatedRequest, query: MerchantSalesQueryDto) {
    return salesScopeForRequest(req.user, query.establishmentId);
  }

  @ApiOperation({
    summary: 'Get customer locations from orders',
    description: 'Aggregates customer city distribution from merchant orders',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Max locations (default: 5)',
  })
  @ApiQuery({
    name: 'startDate',
    required: false,
    type: String,
    description: 'ISO 8601 date — filter orders from this date',
  })
  @ApiResponse({ status: 200, description: 'Customer locations retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized - Merchant access required' })
  @Get('merchant-customer-locations')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.ADMIN, UserRole.LOCATION_MANAGER)
  async getMerchantCustomerLocations(
    @Request() req: AuthenticatedRequest,
    @Query('limit', new DefaultValuePipe(5), ParseIntPipe) limit: number,
    @Query('startDate') startDateStr?: string,
  ): Promise<{
    statusCode: number;
    message: string;
    data: CustomerLocationResponse[];
  }> {
    const startDate = startDateStr ? new Date(startDateStr) : undefined;
    const data = await this.ordersService.getCustomerLocations(
      req.user.userId,
      req.user.role,
      limit,
      startDate,
      req.user.assignedEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Customer locations retrieved successfully',
      data,
    };
  }

  @Get('admin/pending')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  async getPendingOrders(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    const result = await this.ordersService.findAll(
      page,
      limit,
      { status: 'pending' },
      undefined,
      UserRole.ADMIN,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Pending orders retrieved successfully',
      data: result.orders,
      meta: QueryOptimizer.getPaginationMeta(result.total, page, limit),
    };
  }

  @ApiOperation({
    summary: 'Retry payment for a pending-payment order',
    description:
      'Creates a new Konnect payment session or returns the existing active URL. Rate-limited to 3 requests per 5 minutes.',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiResponse({ status: 200, description: 'Payment URL returned' })
  @ApiResponse({ status: 400, description: 'Order is not awaiting payment' })
  @ApiResponse({ status: 429, description: 'Too many retry attempts' })
  @Post(':id/retry-payment')
  @UseGuards(RolesGuard, UserThrottlerGuard)
  @Roles(UserRole.CONSUMER)
  @Throttle({ default: { limit: 3, ttl: 300000 } })
  async retryPayment(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const order = await this.ordersService.findById(id, req.user.userId, req.user.role);
    const customer = order.customerId as {
      firstName?: string;
      lastName?: string;
      email?: string;
    };

    const { payUrl } = await this.konnectOrderService.createRetrySession(order, {
      firstName: customer.firstName ?? '',
      lastName: customer.lastName ?? '',
      email: customer.email ?? req.user.email,
    });

    return {
      statusCode: HttpStatus.OK,
      message: 'Payment session ready',
      data: { payUrl },
    };
  }

  @ApiOperation({
    summary: "Check an online order's payment with Konnect now",
    description:
      'Called by the app the moment Konnect sends the customer back, and while the answer is pending. Asks Konnect live: a completed payment confirms the order before responding (if the webhook is confirming it at that moment, the next check shows it); a completed payment for the wrong amount is set aside for a refund and the order closed; with outcome "failed" and a payment Konnect says is not completed, the order is closed and its food goes back on sale. A slow or unreachable Konnect, or a failed write, changes nothing. Returns the same order as GET /orders/:id.',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiBody({ type: CheckPaymentDto })
  @ApiResponse({ status: 200, description: 'The order after the check' })
  @ApiResponse({ status: 403, description: 'Not your order' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 429, description: 'Too many checks' })
  @Post(':id/payment/check')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard, UserThrottlerGuard)
  @Roles(UserRole.CONSUMER)
  // The app checks at most about once a second right after paying, then every 5 s.
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async checkPayment(
    @ObjectIdParam('id') id: string,
    @Body() dto: CheckPaymentDto,
    @Request() req: AuthenticatedRequest,
  ) {
    await this.unpaidOrders.checkOrderPayment(id, req.user.userId, dto.outcome);
    const order = await this.ordersService.findById(id, req.user.userId, req.user.role);
    return {
      statusCode: HttpStatus.OK,
      message: 'Payment checked',
      data: plainToInstance(
        ConsumerOrderResponseDto,
        toConsumerOrderView(toPlain(order) as Record<string, unknown>, req.user),
        { excludeExtraneousValues: true },
      ),
    };
  }

  @ApiOperation({
    summary: 'Get order by ID',
    description: 'Retrieve detailed information about a specific order',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiResponse({ status: 200, description: 'Order retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Get(':id')
  async findOne(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const isMerchantSide =
      req.user.role === UserRole.MERCHANT ||
      req.user.role === UserRole.ADMIN ||
      req.user.role === UserRole.LOCATION_MANAGER;
    // `commission` is loaded only for MERCHANT / LOCATION_MANAGER / ADMIN -
    // never as part of the default projection every role's read shares.
    const order = await this.ordersService.findById(id, req.user.userId, req.user.role, {
      includeCommission: isMerchantSide,
      assignedEstablishmentId: req.user.assignedEstablishmentId,
    });
    // The view follows who the caller is to this order (`readsAsShop`): a
    // merchant or manager reading an order they placed gets the customer's.
    const shopSide = this.readsAsShop(req.user, order);
    const merchantView =
      shopSide &&
      (req.user.role === UserRole.MERCHANT || req.user.role === UserRole.LOCATION_MANAGER);

    // Shared route: MERCHANT/LOCATION_MANAGER get the money-stripped view;
    // ADMIN and the customer keep the full order.
    const plain = toPlain(order) as Record<string, unknown>;
    if (!shopSide) {
      delete plain['commission'];
    }
    const view = merchantView ? toMerchantOrderView(plain) : plain;

    // "Your earnings" (A2) - same gate as `commission` (shop side), same
    // case logic as merchant-sales via `orderEarningsFor`, never a second
    // formula. Absent entirely when the order has no commission moment yet.
    const earnings =
      isMerchantSide && shopSide
        ? orderEarningsFor(
            view as unknown as Parameters<typeof orderEarningsFor>[0],
            this.merchantSalesService.cutoff(),
          )
        : undefined;
    const viewWithEarnings = earnings ? { ...view, earnings } : view;

    // Three branches, not two: MERCHANT/LOCATION_MANAGER get the honestly
    // stripped MerchantOrderResponseDto (A7); ADMIN keeps the full order
    // (bypassing every DTO, like `forRole`'s ADMIN branch elsewhere in this
    // controller) rather than being routed through the merchant shape, which
    // would now also strip delivery money from ADMIN - a regression A7's own
    // fix would otherwise have introduced, caught by
    // `test/security/merchant-order-money.spec.ts`'s "still sends the
    // delivery fee to ADMIN" row; the customer (whatever their role) gets
    // ConsumerOrderResponseDto.
    const data = merchantView
      ? plainToInstance(MerchantOrderResponseDto, viewWithEarnings, {
          excludeExtraneousValues: true,
        })
      : shopSide && req.user.role === UserRole.ADMIN
        ? viewWithEarnings
        : plainToInstance(
            ConsumerOrderResponseDto,
            toConsumerOrderView(viewWithEarnings, req.user),
            { excludeExtraneousValues: true },
          );

    return {
      statusCode: HttpStatus.OK,
      message: 'Order retrieved successfully',
      data,
    };
  }

  @ApiOperation({
    summary: 'Update order status',
    description: 'Update the status of an order (merchant or admin only)',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiBody({ type: UpdateOrderStatusDto })
  @ApiResponse({ status: 200, description: 'Order status updated successfully' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Not a merchant or admin' })
  // Had no role guard: any signed-in user - a consumer on their own order -
  // could set a status. The service now also limits which statuses, and
  // who handles the order (`OrdersService.handlesOrder`).
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.ADMIN, UserRole.LOCATION_MANAGER)
  @Patch(':id/status')
  async updateStatus(
    @ObjectIdParam('id') id: string,
    @Body() updateStatusDto: UpdateOrderStatusDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const updatedOrder = await this.ordersService.updateStatus(
      id,
      updateStatusDto,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Order status updated successfully',
      data: this.forRole(req.user, updatedOrder),
    };
  }

  /**
   * Confirm order pickup - RATE LIMITED
   *
   * Security: Strict rate limiting to prevent brute-force attacks on pickup codes.
   * - 5 attempts per minute per order per user
   * - Failed attempts are tracked for additional lockout protection
   *
   * @see PickupThrottlerGuard for rate limiting implementation
   */
  @ApiOperation({
    summary: 'Confirm order pickup',
    description:
      'The customer confirms a pickup with the order code (4 digits, 6 for an older order), a location manager of the shop or an admin with the same code, and the merchant with the QR code. pickupCode is always required; only the credential of the role of the caller is checked. Five wrong answers lock the order, and the answer that locks it is the 403. Rate limited to 5 attempts per minute.',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiBody({
    type: ConfirmPickupDto,
    description: 'pickupCode is always required; a merchant also sends qrCode, their credential',
  })
  @ApiResponse({ status: 200, description: 'Order pickup confirmed successfully' })
  @ApiResponse({ status: 400, description: 'Invalid pickup code' })
  @ApiResponse({
    status: 403,
    description: 'Not a party to this order, or the order is locked after five wrong answers',
  })
  @ApiResponse({ status: 429, description: 'Too many attempts - rate limit exceeded' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Patch(':id/confirm-pickup')
  // Had no role guard: a driver or moderator reached the code check and could
  // lock someone else's order. The service then checks the caller's tie to
  // this order before it answers anything about it. AppVersionGuard: an app from
  // before the 4-digit code gets the update prompt, not a refusal it cannot read.
  @UseGuards(AppVersionGuard, RolesGuard, PickupThrottlerGuard)
  @Roles(UserRole.CONSUMER, UserRole.MERCHANT, UserRole.LOCATION_MANAGER, UserRole.ADMIN)
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 5 attempts per 60 seconds
  async confirmPickup(
    @ObjectIdParam('id') id: string,
    @Body() confirmPickupDto: ConfirmPickupDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const updatedOrder = await this.ordersService.confirmPickup(
      id,
      confirmPickupDto,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Order pickup confirmed successfully',
      data: this.forRole(req.user, updatedOrder),
    };
  }

  @ApiOperation({
    summary: 'Cancel an order',
    description: 'Cancel an order with reason (consumer, merchant, or admin)',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiBody({ type: CancelOrderDto })
  @ApiResponse({ status: 200, description: 'Order cancelled successfully' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Patch(':id/cancel')
  async cancel(
    @ObjectIdParam('id') id: string,
    @Body() cancelOrderDto: CancelOrderDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const cancelledOrder = await this.ordersService.cancel(
      id,
      cancelOrderDto,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Order cancelled successfully',
      data: this.forRole(req.user, cancelledOrder),
    };
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  async remove(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const deletedOrder = await this.ordersService.softDeleteOrder(id, req.user.userId);

    return {
      statusCode: HttpStatus.OK,
      message: 'Order soft deleted successfully',
      data: deletedOrder,
    };
  }

  @Post('update-expired')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  async updateExpiredOrders() {
    const updatedCount = await this.ordersService.updateExpiredOrders();

    return {
      statusCode: HttpStatus.OK,
      message: 'Expired orders updated successfully',
      data: {
        updatedCount,
      },
    };
  }

  @ApiOperation({
    summary: 'Get order receipt',
    description: 'Retrieve detailed receipt information for an order',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiResponse({ status: 200, description: 'Order receipt retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Get(':id/receipt')
  async getOrderReceipt(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const order = await this.ordersService.findById(id, req.user.userId, req.user.role, {
      assignedEstablishmentId: req.user.assignedEstablishmentId,
    });

    // These fields are populated at runtime; define minimal shapes for type safety
    const establishment = order.establishmentId as { name?: string };
    const customer = order.customerId as { firstName?: string; lastName?: string };

    // Generate a simplified receipt data
    const receipt: Record<string, unknown> = {
      orderNumber: order.orderNumber,
      establishmentName: establishment.name,
      customerName: [customer.firstName, customer.lastName].filter(Boolean).join(' '),
      orderDate: order.createdAt,
      pickupDate: order.pickupDetails.scheduledDate,
      items: order.items.map(item => ({
        title: item.offerTitle,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        originalPrice: item.originalPrice,
        savings: item.discountAmount,
      })),
      pricing: order.pricing,
      status: order.status,
      paymentStatus: order.paymentStatus,
    };

    // The shop side sees the pickup code on the receipt; the consumer does not
    const shopSide = this.readsAsShop(req.user, order);
    if (shopSide) {
      receipt['pickupCode'] = order.pickupDetails.pickupCode;
    }

    return {
      statusCode: HttpStatus.OK,
      message: 'Order receipt retrieved successfully',
      data: this.forRole(req.user, receipt, shopSide),
    };
  }

  @ApiOperation({
    summary: 'Get order QR code',
    description: 'Retrieve QR code and pickup code for order verification',
  })
  @ApiParam({ name: 'id', description: 'MongoDB ObjectId of the order' })
  @ApiResponse({ status: 200, description: 'QR code retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Get(':id/qr-code')
  async getOrderQRCode(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    const order = await this.ordersService.findById(id, req.user.userId, req.user.role, {
      assignedEstablishmentId: req.user.assignedEstablishmentId,
    });

    const qrImage = await QRCode.toDataURL(order.pickupDetails.qrCode);

    const responseData: Record<string, unknown> = {
      qrCode: order.pickupDetails.qrCode,
      orderId: order._id,
      orderNumber: order.orderNumber,
      qrCodeImage: qrImage,
    };

    // Only the shop side receives the pickup code
    if (this.readsAsShop(req.user, order)) {
      responseData['pickupCode'] = order.pickupDetails.pickupCode;
    }

    return {
      statusCode: HttpStatus.OK,
      message: 'Order QR code retrieved successfully',
      data: responseData,
    };
  }

  @Post(':id/extend-pickup')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER, UserRole.ADMIN)
  async extendPickupTime(
    @ObjectIdParam('id') id: string,
    @Body('newPickupDate') newPickupDate: string,
    @Request() req: AuthenticatedRequest,
  ) {
    await this.ordersService.requestPickupExtension(
      id,
      newPickupDate,
      req.user.userId,
      req.user.role,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Pickup time extension requested',
      data: {
        message: 'Extension request sent to merchant for approval',
      },
    };
  }

  @ApiBody({ type: ApproveExpirationDto })
  @Patch('approve-expiration')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async approveExpiration(
    @Body() body: ApproveExpirationDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const result = await this.ordersService.approveOrdersForExpiration(
      body.orderIds,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );
    return {
      statusCode: 200,
      message: 'Orders approved for expiration successfully',
      data: result,
    };
  }
  @ApiBody({ type: ApprovePickupExtensionDto })
  @Patch(':id/approve-pickup-extension')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async approvePickupExtension(
    @ObjectIdParam('id') orderId: string,
    @Body() body: ApprovePickupExtensionDto,
    @Request() req: AuthenticatedRequest,
  ) {
    const result = await this.ordersService.handlePickupExtensionApproval(
      orderId,
      body.approved,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );
    return result;
  }

  /**
   * Unlock an order locked after five wrong codes, pickup or delivery. An admin
   * on any order, a merchant on their own, a location manager on their
   * establishment's (`OrdersService.handlesOrder`).
   */
  @Patch(':id/unlock-pickup')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.ADMIN, UserRole.LOCATION_MANAGER)
  async unlockPickup(@ObjectIdParam('id') orderId: string, @Request() req: AuthenticatedRequest) {
    const order = await this.ordersService.unlockPickup(
      orderId,
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId,
    );

    return {
      statusCode: HttpStatus.OK,
      message: 'Order pickup unlocked successfully',
      data: this.forRole(req.user, order),
    };
  }
}
