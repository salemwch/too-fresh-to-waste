import type { mongo } from 'mongoose';

import { ONE_ACTIVE_CONFIG_INDEX } from '../../admin/schemas/system-config.schema';
import { liveIndexes } from '../migration-runner';

import type { Migration } from './migration';

const COLLECTION = 'system_configs';
const OLD_INDEX = 'configKey_1';

/**
 * Of each key's active versions, the newest stays active (createdAt, then
 * _id); the others are switched off and stay in the history. Exactly the
 * documents `one_active_config` would refuse to build over. Timestamps are
 * not touched (driver writes): this is not an edit of a version.
 */
async function keepNewestActiveVersion(configs: mongo.Collection): Promise<string> {
  const groups = await configs
    .aggregate<{ _id: string; ids: mongo.ObjectId[] }>([
      { $match: ONE_ACTIVE_CONFIG_INDEX.options.partialFilterExpression },
      { $sort: { configKey: 1, createdAt: -1, _id: -1 } },
      { $group: { _id: '$configKey', ids: { $push: '$_id' } } },
    ])
    .toArray();
  if (groups.length === 0) {
    // The platform runs on the default settings; which stored version (if
    // any) should be live is the admin's call, not the migration's.
    return `${COLLECTION}: no active version, left as it is`;
  }
  const older = groups.flatMap(group => group.ids.slice(1));
  if (older.length === 0) {
    return `${COLLECTION}: one active version per key already`;
  }
  const result = await configs.updateMany(
    { _id: { $in: older }, isActive: true },
    { $set: { isActive: false } },
  );
  return `${COLLECTION}: ${result.modifiedCount} version(s) switched off, the newest of each key kept active`;
}

/**
 * `system_configs.configKey_1` was unique over every version, and every save
 * and rollback stores a new version under the same key, so the second one
 * failed (E11000) after the active version had been switched off: the
 * platform fell back to the default settings. Replaced by
 * `one_active_config`, unique among active versions (the schema's).
 *
 * Built here rather than by the release step, so that the rule holds right
 * after `configKey_1` goes. A collection that does not exist yet has neither:
 * the release step builds the index.
 *
 * Expand/contract: the version still serving during the deploy switches the
 * active version off and then stores the new one, which `one_active_config`
 * accepts, so its saves stop failing. They still build on its lossy view of
 * the settings (every setting a save does not send goes back to its default),
 * the bug the new version fixes: settings are not saved during the deploy.
 * If the build fails after the drop (that version stored a second active
 * version in between), the deploy fails and a rerun converges: duplicates
 * first, then the build. Idempotent: a rerun finds the index built and
 * nothing to switch off.
 */
export const oneActiveConfigVersion: Migration = {
  id: '20261120-01-one-active-config-version',
  description:
    'Replace system_configs.configKey_1 (unique over every version) with one_active_config (unique among active versions), keeping the newest of several active versions',
  async up({ db, log }) {
    const live = await liveIndexes(db, COLLECTION);
    if (live.length === 0) {
      log(`${COLLECTION} does not exist yet: the release step builds its indexes`);
      return;
    }
    const configs = db.collection(COLLECTION);
    const { name } = ONE_ACTIVE_CONFIG_INDEX.options;

    log(await keepNewestActiveVersion(configs));

    // Dropped before the build, so the build does not depend on MongoDB
    // accepting two indexes on `{ configKey: 1 }` side by side.
    if (live.some(index => index.name === OLD_INDEX)) {
      await configs.dropIndex(OLD_INDEX);
      log(`${COLLECTION}.${OLD_INDEX} dropped`);
    }
    if (live.some(index => index.name === name)) {
      log(`${COLLECTION}.${name} already built`);
      return;
    }
    await configs.createIndex(ONE_ACTIVE_CONFIG_INDEX.fields, ONE_ACTIVE_CONFIG_INDEX.options);
    log(`${COLLECTION}.${name} built`);
  },
};
