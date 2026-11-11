import { Body, Controller, Get, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { UserRole } from '@foodwaste/shared';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { GetUser } from '../common/decorators/get-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ObjectIdParam } from '../common/pipes/object-id.pipe';
import { QueryOptimizer } from '../common/utils/query-optimization.util';
import { DriverReportListQueryDto, ReviewDriverReportDto } from './dto/driver-report.dto';
import {
  DriverReportDetailDto,
  DriverReportDto,
  DriverReportListItemDto,
} from './dto/driver-report-response.dto';
import { DriverReportsService } from './services/driver-reports.service';

/**
 * What drivers reported on their deliveries, and failed deliveries, with the
 * driver's position, the customer's pin, the store and the route: the admin
 * review map. ADMIN only, like `DriverCashAdminController`: a driver's
 * location is personal data. Spec:
 * `.claude/work/driver-settlement-rounds-and-reports.md` (T6).
 */
@ApiTags('Admin - Driver reports')
@Controller('admin/driver-reports')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class DriverReportsAdminController {
  constructor(private readonly driverReports: DriverReportsService) {}

  @Get()
  @ApiOperation({ summary: 'Driver reports and failed deliveries, newest first' })
  @ApiResponse({
    status: 200,
    description: 'A page of reports; `meta` carries the pagination',
    type: DriverReportListItemDto,
    isArray: true,
  })
  async list(@Query() query: DriverReportListQueryDto) {
    const result = await this.driverReports.list({
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      page: query.page ?? 1,
      limit: query.limit ?? 20,
    });
    return {
      data: result.data,
      meta: QueryOptimizer.getPaginationMeta(result.total, result.page, result.limit),
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One report with its order, people, store, pin and trail' })
  @ApiResponse({ status: 200, description: 'The report', type: DriverReportDetailDto })
  @ApiResponse({ status: 404, description: 'DRIVER_REPORT_NOT_FOUND' })
  async detail(@ObjectIdParam('id') reportId: string): Promise<DriverReportDetailDto> {
    const result = await this.driverReports.detail(reportId);
    return result;
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Mark a report reviewed, with an optional note' })
  @ApiResponse({
    status: 200,
    description:
      'The report, reviewed. Already reviewed: the report as the first review left it ' +
      '(its reviewer, time and note kept), unchanged.',
    type: DriverReportDto,
  })
  @ApiResponse({ status: 404, description: 'DRIVER_REPORT_NOT_FOUND' })
  async review(
    @ObjectIdParam('id') reportId: string,
    @Body() dto: ReviewDriverReportDto,
    @GetUser('id') adminId: string,
  ): Promise<DriverReportDto> {
    const result = await this.driverReports.review(reportId, adminId, {
      ...(dto.adminNote !== undefined ? { adminNote: dto.adminNote } : {}),
    });
    return result;
  }
}
