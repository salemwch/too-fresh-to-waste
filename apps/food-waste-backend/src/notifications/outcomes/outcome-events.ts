/**
 * What a sent push led to (plan 1C, spec "Outcomes and metrics"): the events
 * that report it, their payloads, and the values a send row records. Every
 * event is emitted on a transition only, after the write that made it, by:
 *
 * - `order.created`: every order placed (`OrdersService.create`), cash or
 *   still waiting for its online payment, after the commit: the attributed
 *   order (owner ruling R2, 2026-10-31);
 * - `order.completed`: the pickup-code confirmation (`OrdersService.confirmPickup`)
 *   and the delivery handed over (`DriversService.markDelivered`): the
 *   successful purchase, when the order is also paid (`isCompletedAndPaid`);
 * - `order.refunded`: the admin refunds of a completed sale (online and in
 *   person, `OrderManagementService`): the successful purchase taken back;
 * - `favorite.removed`: every removal path of `FavoritesService` (the
 *   account-closure cascade is not a removal);
 * - `notification.consent.revoked`: `NotificationConsentService`, granted to revoked;
 * - `notification.push.disabled`: `NotificationPreferencesService`, the master
 *   push switch true to false or the offers channel's push on to off (owner
 *   ruling 2026-10-31 b), read back from the same atomic write;
 * - `notification.device.os_denied`: `NotificationPreferencesService`, a
 *   device's OS permission granted to denied.
 *
 * In process (`EventBusService`): a lost event costs a statistic, never money.
 */

export const CONSENT_REVOKED_EVENT = 'notification.consent.revoked';
export const PUSH_DISABLED_EVENT = 'notification.push.disabled';
export const OS_DENIED_EVENT = 'notification.device.os_denied';

/** A person who turned something off, and when. */
export interface UserTurnedOffEvent {
  userId: string;
  at: Date;
}

export const PURCHASE_KINDS = ['after_open', 'without_open'] as const;
export type PurchaseKind = (typeof PURCHASE_KINDS)[number];

export const OPT_OUT_KINDS = ['consent_revoked', 'push_disabled'] as const;
export type OptOutKind = (typeof OPT_OUT_KINDS)[number];

/**
 * A push the person may tap: one FCM may already have shown (a tap proves it
 * was). Its open is kept; it is counted only on a row that is or becomes
 * `sent` (the engine counts an open it finds when it writes `sent`).
 */
export const OPENABLE_SEND_STATUSES = ['dispatching', 'retry_wait', 'sent', 'unknown'] as const;

/** An order counts as the push's purchase when it comes at most this long after `sentAt`. */
export const PURCHASE_WINDOW_MS = 3 * 3_600_000;
/** An opt-out, an OS revoke or a favourite removal counts when it comes at most this long after `sentAt`. */
export const OUTCOME_WINDOW_MS = 24 * 3_600_000;

/** What `announceTurnedOff` needs of the bus and the logger. */
interface Bus {
  emit(name: string, payload: object): Promise<void>;
}
interface Log {
  error(message: string): void;
}

/**
 * Emits an opt-out event after the write that made it. A failure is logged,
 * never thrown: the person's choice stands whether or not the outcome
 * recorder hears of it (a lost event costs a statistic).
 */
export async function announceTurnedOff(
  bus: Bus,
  logger: Log,
  name: string,
  event: UserTurnedOffEvent,
): Promise<void> {
  try {
    await bus.emit(name, event);
  } catch (error) {
    logger.error(
      `${name} not announced: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
