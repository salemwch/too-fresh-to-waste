/**
 * The moderation dashboard counts, against a real MongoDB.
 *
 * A moderator's report list holds the reports assigned to them and the
 * unassigned ones (`getReports`), but their counts held only the assigned ones.
 * Assigning a report also moves it to In Review, so a moderator's "Pending"
 * and the dashboard's "Open reports" read 0 while unassigned reports waited.
 * The counts now cover what the list shows.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../../test/helpers/mongo-test-uri';
import {
  ReportPriority,
  ReportSchema,
  ReportStatus,
  ReportType,
  type ReportDocument,
} from '../../schemas/report.schema';
import { ReportService } from '../report.service';

const MONGO_URI = requireMongoTestUri();

describe('ReportService.getDashboardStats (real MongoDB)', () => {
  let connection: Connection;
  let reportModel: Model<ReportDocument>;
  let service: ReportService;

  const me = new Types.ObjectId();
  const colleague = new Types.ObjectId();

  async function report(
    status: ReportStatus,
    assignedToModerator: Types.ObjectId | null | undefined,
    type = ReportType.OFFER,
  ): Promise<void> {
    await reportModel.collection.insertOne({
      type,
      targetId: new Types.ObjectId(),
      reporterId: new Types.ObjectId(),
      reason: 'inappropriate_content',
      description: 'A report',
      status,
      priority: ReportPriority.MEDIUM,
      // `undefined` leaves the field out, as a report that was never assigned.
      ...(assignedToModerator === undefined ? {} : { assignedToModerator }),
      createdAt: new Date(),
    });
  }

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `report_dashboard_stats_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    reportModel = connection.model('Report', ReportSchema) as unknown as Model<ReportDocument>;
    service = Object.create(ReportService.prototype) as ReportService;
    Object.assign(service, { reportModel });

    await report(ReportStatus.PENDING, undefined, ReportType.USER); // never assigned
    await report(ReportStatus.PENDING, null); // unassigned again
    await report(ReportStatus.PENDING, colleague); // a colleague's
    await report(ReportStatus.IN_REVIEW, me); // mine
    await report(ReportStatus.IN_REVIEW, colleague); // a colleague's
    await report(ReportStatus.RESOLVED, me); // mine
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it("counts a moderator's own reports and the unassigned ones, as their list shows", async () => {
    const stats = await service.getDashboardStats(me.toHexString(), UserRole.MODERATOR);

    expect(stats).toEqual({
      total: 4,
      pending: 2,
      inReview: 1,
      resolved: 1,
      byPriority: { [ReportPriority.MEDIUM]: 4 },
      byType: { [ReportType.USER]: 1, [ReportType.OFFER]: 3 },
      assignedToMe: 2,
    });
  });

  it('lists the same reports for a moderator as their counts', async () => {
    const { reports, total } = await service.getReports({}, me.toHexString(), UserRole.MODERATOR);

    expect(total).toBe(4);
    expect(reports).toHaveLength(4);
  });

  it('counts every report for an admin', async () => {
    const stats = await service.getDashboardStats(
      new Types.ObjectId().toHexString(),
      UserRole.ADMIN,
    );

    expect(stats.total).toBe(6);
    expect(stats.pending).toBe(3);
    expect(stats.inReview).toBe(2);
    expect(stats.resolved).toBe(1);
    expect(stats.assignedToMe).toBe(0);
  });
});
