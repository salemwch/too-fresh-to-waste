import { DateTime } from 'luxon';

/**
 * Where pickup slots are read. A slot ("18:00") is a wall-clock time at the
 * shop, and every shop is in Tunisia; offers are entered in the same zone
 * (`TimezoneUtil` default, `Geozone.timezone` default).
 */
export const PICKUP_TIMEZONE = 'Africa/Tunis';

/** The order DTO's slot pattern (`create-order.dto.ts`). */
const SLOT_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/u;

/**
 * The instant a slot time ("18:00") falls on, on the shop's calendar day of
 * `day`.
 *
 * This replaced `new Date(day).setHours(h, m)`, which read the time in the
 * server's zone on the server's calendar day. The API runs in UTC, so every
 * pickup was stored an hour late (18:00Z is 19:00 in Tunis) and an order placed
 * between midnight and 01:00 in Tunis was dated the day before - which closed
 * its cancellation window at once.
 *
 * Reading an order stored the old way gives its real slot back: its instant
 * still falls on the right day in Tunis, except for a slot from 23:00, which
 * old code stored on the next day.
 *
 * `time` is `H:mm` / `HH:mm`, which the order DTO enforces. Anything else
 * gives an invalid Date rather than a guessed hour: Luxon ignores a missing
 * minute instead of rejecting it.
 */
export function pickupSlotInstant(day: Date | string, time: string): Date {
  const match = SLOT_TIME.exec(time);
  const local = DateTime.fromJSDate(new Date(day), { zone: PICKUP_TIMEZONE });
  if (match === null || !local.isValid) {
    return new Date(Number.NaN);
  }
  return local
    .set({ hour: Number(match[1]), minute: Number(match[2]), second: 0, millisecond: 0 })
    .toJSDate();
}
