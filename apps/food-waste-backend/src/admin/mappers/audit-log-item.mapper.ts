import type { LeanDocument } from '../../common/types/mongoose.types';
import type { AuditLogItemResponseDto } from '../dto/admin-analytics-response.dto';
import type { AdminAuditLogDocument } from '../schemas/admin-audit-log.schema';

/**
 * `adminId` as the audit reads return it: the administrator's account once
 * `AdminAuditService` has looked it up (a Mongoose `ObjectId` also answers
 * `_id`, itself), nothing when that account is gone.
 */
type AuditAdmin = { _id: { toString(): string }; firstName?: string } | null | undefined;

/**
 * One audit entry as every admin route sends it (`AuditLogItemResponseDto`):
 * the audit log, the recent activity and an establishment's activity.
 */
export function toAuditLogItem(log: LeanDocument<AdminAuditLogDocument>): AuditLogItemResponseDto {
  const admin = log.adminId as unknown as AuditAdmin;
  return {
    id: String(log._id),
    adminId: admin?._id.toString() ?? '',
    adminEmail: log.adminEmail,
    adminFirstName: admin?.firstName ?? '',
    action: log.action,
    targetType: log.targetType as AuditLogItemResponseDto['targetType'],
    ...(log.targetId !== undefined && { targetId: log.targetId }),
    ...(log.previousValue !== undefined && { previousValue: log.previousValue }),
    ...(log.newValue !== undefined && { newValue: log.newValue }),
    ...(log.reason !== undefined && { reason: log.reason }),
    timestamp: log.timestamp,
    ipAddress: log.ipAddress,
    userAgent: log.userAgent,
  };
}
