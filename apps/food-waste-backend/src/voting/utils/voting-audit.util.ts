import { Types, type Model } from 'mongoose';

import type { VotingAuditLogDocument } from '../schemas/voting-audit-log.schema';

/** One season transition in the audit log; `performedBy` is absent for the cron. */
export async function writeVotingAudit(
  auditLogModel: Model<VotingAuditLogDocument>,
  entry: {
    cycleId: Types.ObjectId;
    action: string;
    fromStatus: string;
    toStatus: string;
    performedBy?: string | undefined;
  },
): Promise<void> {
  await auditLogModel.create({
    cycleId: entry.cycleId,
    action: entry.action,
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    ...(entry.performedBy ? { performedBy: new Types.ObjectId(entry.performedBy) } : {}),
  });
}
