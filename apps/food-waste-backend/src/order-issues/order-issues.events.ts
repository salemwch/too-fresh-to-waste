/**
 * Emitted (in process, EventEmitter2) after a transaction that opened a
 * consumer_cancel or merchant_cancel refund case has committed, so support is
 * emailed right away. Only a shortcut: the support-email sweep finds any case
 * whose email was not sent, so a lost event delays the email by at most one
 * sweep, it never loses it.
 */
export const REFUND_CASE_OPENED = 'refund-case.opened';

export interface RefundCaseOpenedEvent {
  orderId: string;
}
