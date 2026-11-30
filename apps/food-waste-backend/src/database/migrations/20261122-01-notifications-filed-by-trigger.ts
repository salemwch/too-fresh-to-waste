import { TRIGGER_CHANNEL } from '../../notifications/preferences/send-preference';
import { updateInBatches } from '../batched-update';

import type { Migration } from './migration';

const COLLECTION = 'notifications';

/**
 * Every stored notification filed under its trigger's channel
 * (`TRIGGER_CHANNEL`, `notification-preference-gate.md`). Before it, a trigger
 * missing from the old map was filed under `admin`, and the driver's job alert
 * under `offers`, so the admin channel breakdown mixed both filings until
 * those records expired (30-day TTL).
 *
 * Per trigger, only the records filed elsewhere, in batches: idempotent, and a
 * rerun changes nothing. A record whose trigger is not in the map is left as
 * it is. Expand/contract: the version serving during the deploy counts, filters
 * and returns records by `channel` (admin stats, the user's list, the privacy
 * export), and finds each record under one of the channels it knows; a record
 * it writes in that window under its old map keeps that filing until it
 * expires.
 */
export const notificationsFiledByTrigger: Migration = {
  id: '20261122-01-notifications-filed-by-trigger',
  description: "File every stored notification under its trigger's channel (TRIGGER_CHANNEL)",
  async up({ db, log }) {
    const notifications = db.collection(COLLECTION);
    let moved = 0;
    for (const [trigger, channel] of Object.entries(TRIGGER_CHANNEL)) {
      moved += await updateInBatches(
        notifications,
        { trigger, channel: { $ne: channel } },
        { $set: { channel } },
      );
    }
    log(`${COLLECTION}: ${moved} record(s) filed under their trigger's channel`);
  },
};
