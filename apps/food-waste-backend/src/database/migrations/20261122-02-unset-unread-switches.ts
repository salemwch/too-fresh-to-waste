import { SETTABLE_CHANNELS } from '../../notifications/preferences/send-preference';

import { updateInBatches } from '../batched-update';

import type { Migration } from './migration';

const COLLECTION = 'notification_preferences';
const SECURITY = 'channels.security';

/**
 * Removes the category entries nothing reads, so every stored entry is an
 * object a switch can be written into (`channels.<category>.<type>`):
 *
 * - `security`: not a switch any more (owner, 2026-11-22). It files account
 *   notices only, and those obey the master push switch alone. GET no longer
 *   lists it, PATCH refuses it, new rows do not start with it.
 * - an entry that is not an object (`null`, a string): the old PATCH replaced
 *   a whole entry with whatever it was sent. The send check and GET already
 *   read such an entry as the category's defaults; the new per-switch write
 *   cannot write inside it.
 *
 * In batches; idempotent: a rerun finds neither. Expand/contract: the version
 * serving during the deploy reads no security switch either (account notices
 * skipped every switch there) and reads a malformed entry as the defaults. A
 * row it writes in that window may hold either again; the new version reads
 * them the same way, and its PATCH replaces a non-object entry whole.
 */
export const unsetUnreadSwitches: Migration = {
  id: '20261122-02-unset-unread-switches',
  description:
    'Remove the unread security switches and any category entry that is not an object from notification_preferences',
  async up({ db, log }) {
    const preferences = db.collection(COLLECTION);
    const security = await updateInBatches(
      preferences,
      { [SECURITY]: { $exists: true } },
      { $unset: { [SECURITY]: '' } },
    );
    log(`${COLLECTION}: security switches removed from ${security} row(s)`);
    let malformed = 0;
    for (const channel of SETTABLE_CHANNELS) {
      const path = `channels.${channel}`;
      malformed += await updateInBatches(
        preferences,
        { [path]: { $exists: true, $not: { $type: 'object' } } },
        { $unset: { [path]: '' } },
      );
    }
    log(`${COLLECTION}: ${malformed} category entr(ies) that were not objects removed`);
  },
};
