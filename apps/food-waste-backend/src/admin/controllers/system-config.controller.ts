import {
  Controller,
  Get,
  Put,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Logger,
  Req,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import {
  ISystemConfig,
  IConfigValidationResult,
} from '../../common/interfaces/system-config.interface';
import { IpAddress, UserAgent } from '../decorators';
import { ImportConfigDto } from '../decorators/config-item';
import {
  SystemConfigExportResponseDto,
  SystemConfigResponseDto,
} from '../dto/system-config-response.dto';
import { UpdateSystemConfigDto } from '../dto/system-config.dto';
import { AdminOnlyGuard } from '../guards/admin-only.guard';
import { type ConfigExportData, SystemConfigService } from '../services/system-config.service';

@ApiTags('Admin System Configuration')
@Controller('admin/config')
@UseGuards(JwtAuthGuard, AdminOnlyGuard)
@ApiBearerAuth()
export class SystemConfigController {
  private readonly logger = new Logger(SystemConfigController.name);

  constructor(private readonly systemConfigService: SystemConfigService) {}

  @Get()
  @ApiOperation({
    summary: 'Get current system configuration',
    description: 'Retrieve the current active system configuration',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'The active configuration, or the defaults before the first save',
    type: SystemConfigResponseDto,
  })
  async getSystemConfig(): Promise<ISystemConfig> {
    const result = await this.systemConfigService.getSystemConfig();
    return result;
  }

  @Put()
  @ApiOperation({
    summary: 'Update system configuration',
    description:
      'Update system configuration settings. Creates a new version and deactivates the previous one.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'System configuration updated successfully',
    type: SystemConfigResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Configuration validation failed',
  })
  async updateSystemConfig(
    @Body() updateDto: UpdateSystemConfigDto,
    @Req() req: { user: { userId: string; email: string } },
    @IpAddress() ipAddress: string,
    @UserAgent() userAgent: string,
  ): Promise<ISystemConfig> {
    const admin = req.user;

    this.logger.log(`Admin ${admin.email} updating system configuration`);

    const result = await this.systemConfigService.updateSystemConfig(
      updateDto,
      admin.userId,
      admin.email,
      ipAddress,
      userAgent,
    );
    return result;
  }

  @Get('history')
  @ApiOperation({
    summary: 'Get configuration history',
    description: 'Retrieve the history of system configuration changes',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Configuration history retrieved successfully',
    type: [SystemConfigResponseDto],
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Maximum number of results (default: 20)',
  })
  async getConfigHistory(@Query('limit') limit?: number): Promise<ISystemConfig[]> {
    const result = await this.systemConfigService.getConfigHistory(limit ?? 20);
    return result;
  }

  @Post('rollback/:version')
  // The answer is the new active version, as a save's is: 200 like PUT, not
  // Nest's POST default of 201, which the document never declared.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rollback to previous configuration version',
    description: 'Rollback system configuration to a specific version',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Configuration rolled back successfully',
    type: SystemConfigResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'Configuration version not found',
  })
  @ApiParam({ name: 'version', description: 'Configuration version to rollback to' })
  async rollbackToVersion(
    @Param('version') version: string,
    @Req() req: { user: { userId: string; email: string } },
    @IpAddress() ipAddress: string,
    @UserAgent() userAgent: string,
  ): Promise<ISystemConfig> {
    const admin = req.user;

    this.logger.warn(`Admin ${admin.email} rolling back configuration to version ${version}`);

    const result = await this.systemConfigService.rollbackToVersion(
      version,
      admin.userId,
      admin.email,
      ipAddress,
      userAgent,
    );
    return result;
  }

  @Get('export')
  @ApiOperation({
    summary: 'Export system configuration',
    description:
      'The version in its stored form (schema field names), as JSON inside the normal envelope, not a file download',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Configuration exported successfully',
    type: SystemConfigExportResponseDto,
  })
  @ApiQuery({
    name: 'version',
    required: false,
    type: String,
    description: 'Specific version to export (default: current)',
  })
  async exportConfig(@Query('version') version?: string): Promise<ConfigExportData> {
    const result = await this.systemConfigService.exportConfig(version);
    return result;
  }

  @Post('import')
  @ApiOperation({
    summary: 'Import system configuration',
    description: 'Import and apply system configuration from JSON data',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Configuration imported successfully',
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Import validation failed',
  })
  @ApiConsumes('application/json')
  @ApiBody({
    description: 'Configuration data to import',
    schema: {
      type: 'object',
      properties: {
        version: { type: 'string' },
        platformSettings: { type: 'object' },
        notificationSettings: { type: 'object' },
        securitySettings: { type: 'object' },
        paymentSettings: { type: 'object' },
        description: { type: 'string' },
      },
    },
  })
  async importConfig(
    @Body() importData: ImportConfigDto,
    @Req() req: { user: { userId: string; email: string } },
    @IpAddress() ipAddress: string,
    @UserAgent() userAgent: string,
  ): Promise<ISystemConfig> {
    const admin = req.user;

    this.logger.log(
      `Admin ${admin.email} importing configuration from version ${importData.version || 'unknown'}`,
    );

    const result = await this.systemConfigService.importConfig(
      importData,
      admin.userId,
      admin.email,
      ipAddress,
      userAgent,
    );
    return result;
  }

  @Post('validate-import')
  @ApiOperation({
    summary: 'Validate configuration import',
    description: 'Validate configuration data without applying it',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description: 'Configuration validation completed',
  })
  @ApiConsumes('application/json')
  validateConfigImport(@Body() importData: ImportConfigDto): IConfigValidationResult {
    return this.systemConfigService.validateConfigImport(importData);
  }
}
