import { ORDER_ISSUE_DESCRIPTION_MAX, OrderIssueReason, UserRole } from '@foodwaste/shared';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { UserThrottlerGuard } from '../common/guards/user-throttler.guard';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';

import { CreateOrderIssueDto, OrderIssueResponseDto } from './dto/order-issue.dto';
import { OrderIssueUploadInterceptor } from './order-issue-upload.interceptor';
import { OrderIssuesService } from './order-issues.service';

/**
 * A consumer reports a problem with one of their orders. Guards run before the
 * file interceptor, so an anonymous or non-consumer request is refused before
 * any upload is read; multer then stops reading a photo past the size limit.
 */
@ApiTags('Order issues')
@ApiBearerAuth('JWT-auth')
@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrderIssuesController {
  constructor(private readonly orderIssuesService: OrderIssuesService) {}

  @Post(':orderId/issues')
  @UseGuards(RolesGuard, UserThrottlerGuard)
  @Roles(UserRole.CONSUMER)
  // One report per order is the real limit (unique index); this caps abuse.
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @UseInterceptors(OrderIssueUploadInterceptor)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Report a problem with an order',
    description:
      'multipart/form-data: `reason`, optional `description` (required for "other"), optional `photo` (required for not_as_described and food_safety). One report per order; support is emailed.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiParam({ name: 'orderId', description: 'MongoDB ObjectId of the order' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['reason'],
      properties: {
        reason: { type: 'string', enum: Object.values(OrderIssueReason) },
        description: { type: 'string', maxLength: ORDER_ISSUE_DESCRIPTION_MAX },
        photo: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Report stored', type: OrderIssueResponseDto })
  @ApiResponse({
    status: 400,
    description:
      'ORDER_ISSUE_NOT_ELIGIBLE, ORDER_ISSUE_WINDOW_CLOSED, ORDER_ISSUE_PHOTO_REQUIRED, ORDER_ISSUE_PHOTO_INVALID (also a second file or a file under another field), ORDER_ISSUE_DESCRIPTION_REQUIRED',
  })
  @ApiResponse({ status: 403, description: 'Not your order' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  @ApiResponse({ status: 409, description: 'ORDER_ISSUE_ALREADY_REPORTED' })
  @ApiResponse({ status: 413, description: 'PAYLOAD_TOO_LARGE: photo larger than 8 MB' })
  @ApiResponse({ status: 429, description: 'Too many reports' })
  async create(
    @ObjectIdParam('orderId') orderId: string,
    @Body() dto: CreateOrderIssueDto,
    @UploadedFile() photo: Express.Multer.File | undefined,
    @Request() req: AuthenticatedRequest,
  ) {
    const issue = await this.orderIssuesService.create(orderId, req.user.userId, dto, photo);
    return {
      statusCode: HttpStatus.CREATED,
      message: 'Problem reported',
      data: issue,
    };
  }

  @Get(':orderId/issue')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER)
  @ApiOperation({
    summary: 'My report on this order',
    description: 'The report (reason, status, createdAt) or `data: null` when none exists.',
  })
  @ApiParam({ name: 'orderId', description: 'MongoDB ObjectId of the order' })
  @ApiResponse({ status: 200, description: 'The report, or null', type: OrderIssueResponseDto })
  @ApiResponse({ status: 403, description: 'Not your order' })
  @ApiResponse({ status: 404, description: 'Order not found' })
  async findMine(@ObjectIdParam('orderId') orderId: string, @Request() req: AuthenticatedRequest) {
    const issue = await this.orderIssuesService.findForOrder(orderId, req.user.userId);
    return {
      statusCode: HttpStatus.OK,
      message: issue ? 'Report found' : 'No report for this order',
      data: issue,
    };
  }
}
