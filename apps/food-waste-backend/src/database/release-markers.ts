import type { mongo } from 'mongoose';

/**
 * Reader markers: "reader first" enforced instead of documented, for a change
 * whose new stored form the version before cannot read
 * (`.claude/work/merchant-signup-followups.md`, E2).
 *
 * Render keeps the old version serving until the new one is healthy, so a
 * value written in the new form during a deploy breaks the old version for
 * that window, and for good if the deploy then fails. A marker has three
 * states:
 *
 * - `absent`: no version that reads the new form has booted. Nothing may be
 *   written in it.
 * - `booted`: one has booted (the app records it at startup). It may still be
 *   the deploy in progress, with the old version serving beside it, so
 *   nothing is written in the new form yet.
 * - `armed`: a release step ran after a reader booted, so the version serving
 *   while that release step ran was a reader. The new form may be written by
 *   the release step from then on, and by the app from its next boot.
 *
 * So the first deploy that carries a reader never writes the new form, and
 * the deploy after it does, whatever the setting says.
 *
 * Kept in `schema_release_markers`, beside `schema_migrations` and its lock;
 * the driver writes it directly (no Mongoose model).
 */
export const RELEASE_MARKERS_COLLECTION = 'schema_release_markers';

export type ReaderState = 'absent' | 'booted' | 'armed';

interface ReleaseMarker {
  _id: string;
  bootedAt: Date;
  armedAt?: Date;
}

const stateOf = (marker: ReleaseMarker | null): ReaderState => {
  if (marker === null) {
    return 'absent';
  }
  return marker.armedAt instanceof Date ? 'armed' : 'booted';
};

const markers = (db: mongo.Db): mongo.Collection<ReleaseMarker> =>
  db.collection<ReleaseMarker>(RELEASE_MARKERS_COLLECTION);

/**
 * The app at startup: records that a version reading `name`'s new form has
 * booted (idempotent: the first boot's time stays) and returns the state as
 * it stands now. Only `armed` lets the app write the new form.
 */
export async function recordReaderBoot(db: mongo.Db, name: string): Promise<ReaderState> {
  try {
    const marker = await markers(db).findOneAndUpdate(
      { _id: name },
      { $setOnInsert: { bootedAt: new Date() } },
      { upsert: true, returnDocument: 'after' },
    );
    return stateOf(marker);
  } catch (err) {
    // PM2 workers boot together: two upserts of one `_id` race, and the one
    // that loses gets E11000 while the marker it wanted is there.
    if ((err as { code?: unknown }).code !== 11000) {
      throw err;
    }
    return stateOf(await markers(db).findOne({ _id: name }));
  }
}

/**
 * The release step: the state it finds, and, when a reader has booted but is
 * not armed yet, arms it (not in a dry run). The caller may write the new
 * form when the state found is not `absent`.
 */
export async function armReader(db: mongo.Db, name: string, dryRun: boolean): Promise<ReaderState> {
  const state = stateOf(await markers(db).findOne({ _id: name }));
  if (state === 'booted' && !dryRun) {
    await markers(db).updateOne(
      { _id: name, armedAt: { $exists: false } },
      { $set: { armedAt: new Date() } },
    );
  }
  return state;
}
