import { UserStatus } from '@foodwaste/shared';
import type { mongo } from 'mongoose';

import { anonymizedAccountUpdate } from '../../users/utils/account-anonymization.util';

import type { Migration } from './migration';

/** The part of an archived user snapshot that identifies no one. */
interface ArchivedUserSnapshot {
  _id: mongo.ObjectId;
  originalId: mongo.ObjectId;
  archivedAt?: Date;
  document?: {
    role?: string;
    authProvider?: string;
    organizationId?: unknown;
    assignedEstablishmentId?: unknown;
    createdAt?: Date;
    deletedAt?: Date;
  };
}

/** Read with a projection, so the personal data in the snapshot never leaves the server. */
const SNAPSHOT_PROJECTION = {
  originalId: 1,
  archivedAt: 1,
  'document.role': 1,
  'document.authProvider': 1,
  'document.organizationId': 1,
  'document.assignedEstablishmentId': 1,
  'document.createdAt': 1,
  'document.deletedAt': 1,
};

const CLOSED = [UserStatus.DELETED, UserStatus.ANONYMIZED];

/**
 * A user row is never removed any more (`.claude/work/account-closure-anonymisation.md`).
 * This repairs what the old code left:
 *
 * 1. Every `archive_data` user snapshot (the nightly archive copied closed
 *    accounts there whole, password hash and IPs included, then removed the
 *    row) becomes an anonymised row under its original id, so the orders,
 *    payments and reviews pointing at that id resolve again. The snapshot is
 *    then deleted: it is a copy of the personal data of someone who asked to
 *    leave, and its non-personal part (role, links, dates) is now on the row.
 * 2. Rows the old `anonymizeUser` wrote kept the phone, the profile photo and
 *    the Google id (it passed `undefined`, which Mongoose drops): anonymised
 *    again with the one shared update.
 *
 * Idempotent: the stub is an upsert on the original id, the anonymisation
 * writes the same values, and a snapshot is deleted only once its row is
 * anonymised, so a rerun after a failure picks up where it stopped. An id
 * whose row exists and is not closed is left alone, snapshot included, and
 * logged. Expand only: the old version reads these rows as any closed account.
 */
export const anonymizeClosedAccounts: Migration = {
  id: '20261022-01-anonymize-closed-accounts',
  description:
    'Turn archived user snapshots into anonymised rows under their original id, delete the snapshots, and finish half-anonymised rows',
  async up({ db, log }) {
    const now = new Date();
    const users = db.collection('users');
    const archive = db.collection<ArchivedUserSnapshot>('archive_data');

    let restored = 0;
    let skipped = 0;
    const snapshots = archive
      .find({ sourceCollection: 'users' }, { projection: SNAPSHOT_PROJECTION })
      .batchSize(200);
    for await (const snapshot of snapshots) {
      const kept = snapshot.document ?? {};
      const closedAt = kept.deletedAt ?? snapshot.archivedAt ?? now;
      await users.updateOne(
        { _id: snapshot.originalId },
        {
          $setOnInsert: {
            role: kept.role ?? 'consumer',
            authProvider: kept.authProvider ?? 'local',
            status: UserStatus.DELETED,
            createdAt: kept.createdAt ?? closedAt,
            deletedAt: closedAt,
            ...(kept.organizationId ? { organizationId: kept.organizationId } : {}),
            ...(kept.assignedEstablishmentId
              ? { assignedEstablishmentId: kept.assignedEstablishmentId }
              : {}),
          },
        },
        { upsert: true },
      );
      const anonymized = await users.updateOne(
        { _id: snapshot.originalId, status: { $in: CLOSED } },
        anonymizedAccountUpdate(now),
      );
      if (anonymized.matchedCount === 0) {
        skipped += 1;
        log(`archived user ${String(snapshot.originalId)}: a live row has this id, left as is`);
        continue;
      }
      await archive.deleteOne({ _id: snapshot._id });
      restored += 1;
    }

    const finished = await users.updateMany(
      { $or: [{ status: UserStatus.ANONYMIZED }, { isAnonymized: true }] },
      anonymizedAccountUpdate(now),
    );

    log(
      `${restored} archived account(s) restored as anonymised rows, ${skipped} left (live row), ${finished.modifiedCount} anonymised row(s) finished`,
    );
  },
};
