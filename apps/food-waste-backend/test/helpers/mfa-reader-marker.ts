import mongoose, { type mongo } from 'mongoose';

import { MFA_READER_MARKER } from '../../src/auth/utils/mfa-secret-vault';
import { RELEASE_MARKERS_COLLECTION } from '../../src/database/release-markers';

interface Marker {
  _id: string;
  bootedAt: Date;
  armedAt?: Date;
}

/**
 * The two-step reader marker as a database past its first deploy of the
 * at-rest code holds it (database/release-markers.ts): armed, so an app booted
 * with MFA_SECRETS_AT_REST on writes sealed and peppered values.
 */
export async function armMfaReader(db: mongo.Db): Promise<void> {
  const at = new Date();
  await db
    .collection<Marker>(RELEASE_MARKERS_COLLECTION)
    .updateOne(
      { _id: MFA_READER_MARKER },
      { $set: { bootedAt: at, armedAt: at } },
      { upsert: true },
    );
}

/** The marker as before the first deploy of the at-rest code: none. */
export async function clearMfaReader(db: mongo.Db): Promise<void> {
  await db.collection<Marker>(RELEASE_MARKERS_COLLECTION).deleteOne({ _id: MFA_READER_MARKER });
}

/** The marker's state, for a test to assert what boot and release did to it. */
export async function mfaReaderMarker(db: mongo.Db): Promise<Marker | null> {
  const marker = await db
    .collection<Marker>(RELEASE_MARKERS_COLLECTION)
    .findOne({ _id: MFA_READER_MARKER });
  return marker;
}

/** `armMfaReader` before any app is booted on that database (no connection yet). */
export async function armMfaReaderAt(uri: string, dbName: string): Promise<void> {
  const connection = await mongoose.createConnection(uri, { dbName }).asPromise();
  try {
    if (!connection.db) {
      throw new Error('no db');
    }
    await armMfaReader(connection.db);
  } finally {
    await connection.close();
  }
}
