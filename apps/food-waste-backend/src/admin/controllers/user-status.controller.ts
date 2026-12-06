import { Body, Controller, HttpStatus, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { IUser } from '../../common/interfaces/user.interface';
import { ObjectIdParam } from '../../common/pipes/object-id.pipe';
import { IpAddress, UserAgent } from '../decorators';
import { UpdateUserStatusDto } from '../dto/user-management.dto';
import { AdminOnlyGuard } from '../guards/admin-only.guard';
import { UserManagementService } from '../services/user-management.service';

/**
 * `PATCH /users/:id/status`, kept at its address, answered by the one status
 * change there is: `UserManagementService.updateUserStatus`, as
 * `PATCH /admin/users/:userId/status` is. It refuses closing and erasing
 * statuses and any status on a closed account, writes the audit row, and emits
 * the events whose listeners end the account's sessions. It lives in the admin
 * module because the users module cannot depend on it (the admin module
 * imports the users module).
 */
@ApiTags('👥 User Management')
@Controller('users')
@UseGuards(JwtAuthGuard, AdminOnlyGuard)
@ApiBearerAuth()
export class UserStatusController {
  constructor(private readonly userManagementService: UserManagementService) {}

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Update user status',
    description:
      'Same change as PATCH /admin/users/{userId}/status: audited, and suspending or blocking ends the account sessions.',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'User status updated successfully' })
  @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'User not found' })
  @ApiParam({ name: 'id', description: 'User ID' })
  async updateStatus(
    @ObjectIdParam('id') id: string,
    @Body() updateDto: UpdateUserStatusDto,
    @Req() req: { user: { userId: string; email: string } },
    @IpAddress() ipAddress: string,
    @UserAgent() userAgent: string,
  ): Promise<IUser> {
    const result = await this.userManagementService.updateUserStatus(
      id,
      updateDto,
      req.user.userId,
      req.user.email,
      ipAddress,
      userAgent,
    );
    return result;
  }
}
