import { UserRole } from '@foodwaste/shared';
import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags, ApiBearerAuth } from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { QueryOptimizer } from '../../common/utils/query-optimization.util';
import { PaymentManagementService } from '../services/payment-management.service';
import { PageQuery, LimitQuery } from '../../common/pipes/query-params.pipe';

@ApiTags('Admin — Payment Management')
@Controller('admin/payments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@ApiBearerAuth()
export class PaymentManagementController {
  constructor(private readonly paymentManagementService: PaymentManagementService) {}

  @Get('stats')
  @ApiOperation({ summary: 'Platform-wide payment statistics' })
  @ApiResponse({ status: 200, description: 'Payment stats retrieved' })
  async getStats() {
    const stats = await this.paymentManagementService.getAdminPaymentStats();
    return {
      message: 'Payment statistics retrieved successfully',
      data: stats,
    };
  }

  @Get('payouts')
  @ApiOperation({ summary: 'Merchant payout summaries (wallets)' })
  @ApiResponse({ status: 200, description: 'Payout summaries retrieved' })
  async getPayouts(
    @PageQuery() page: number,
    @LimitQuery({ default: 20, max: 100 }) limit: number,
  ) {
    const result = await this.paymentManagementService.getPayoutSummaries(page, limit);
    return {
      message: 'Payout summaries retrieved successfully',
      data: result.data,
      meta: QueryOptimizer.getPaginationMeta(result.total, result.page, result.limit),
    };
  }
}
