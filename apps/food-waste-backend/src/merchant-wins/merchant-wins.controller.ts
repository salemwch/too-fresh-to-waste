import { UserRole } from '@foodwaste/shared';
import { Controller, Get, HttpStatus, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { strictValidation } from '../common/pipes/validation-pipes';
import type { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { MerchantSalesQueryDto } from '../merchant-sales/dto/merchant-sales-query.dto';
import { salesScopeForRequest } from '../merchant-sales/merchant-sales.scope';
import { MerchantWinsResponseDto, WinsFundItemDto } from './dto/merchant-wins-response.dto';
import { MerchantWinsService } from './merchant-wins.service';

/**
 * The merchant "My wins" page. Open to every merchant: no Pro guard, on
 * purpose (`.claude/work/merchant-wins-page.md`, owner 2026-11-13).
 */
@ApiTags('merchant-wins')
@ApiExtraModels(WinsFundItemDto)
@ApiBearerAuth('JWT-auth')
@Controller('merchant-wins')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
export class MerchantWinsController {
  constructor(private readonly merchantWinsService: MerchantWinsService) {}

  @Get()
  @ApiOperation({
    summary: "What the platform brought the merchant's shops, for a period",
    description:
      'Money received, the shop value of the food saved, customers, milestones and the community fund. Same orders as the earnings card; a location manager is pinned to the assigned shop.',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'Wins', type: MerchantWinsResponseDto })
  async getWins(
    @Request() req: AuthenticatedRequest,
    @Query(strictValidation()) query: MerchantSalesQueryDto,
  ): Promise<{ statusCode: number; message: string; data: MerchantWinsResponseDto }> {
    const data = await this.merchantWinsService.wins(
      salesScopeForRequest(req.user, query.establishmentId),
      query.period ?? 'month',
    );
    return { statusCode: HttpStatus.OK, message: 'Wins retrieved successfully', data };
  }
}
