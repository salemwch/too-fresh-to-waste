/**
 * pickupReminderAt decides when (and whether) the order-creation path queues
 * the punctual reminder job. The sweep's MongoDB filter encodes the same
 * offset; the integration spec drives that side.
 */
import { ORDER_GRACE_PERIOD_MS } from '@foodwaste/shared';

import { PICKUP_REMINDER_LEAD_MS, pickupReminderAt } from './pickup-reminder.service';

const EXPIRES_AT = new Date('2026-10-14T20:30:00.000Z');

describe('pickupReminderAt', () => {
  it('is two hours before the pickup window ends (expiresAt less the grace period)', () => {
    const at = pickupReminderAt({ deliveryMode: 'pickup', expiresAt: EXPIRES_AT });

    // The window ends at offer.availableUntil = expiresAt - grace (18:00Z here).
    expect(at?.toISOString()).toBe('2026-10-14T18:00:00.000Z');
    expect(at?.getTime()).toBe(
      EXPIRES_AT.getTime() - ORDER_GRACE_PERIOD_MS - PICKUP_REMINDER_LEAD_MS,
    );
  });

  it.each([
    ['a delivery order', { deliveryMode: 'delivery', expiresAt: EXPIRES_AT }],
    ['an order with no delivery mode', { expiresAt: EXPIRES_AT }],
    ['a pickup order with no expiresAt', { deliveryMode: 'pickup' }],
    ['a pickup order with a null expiresAt', { deliveryMode: 'pickup', expiresAt: null }],
    [
      'a pickup order with an unparseable expiresAt',
      { deliveryMode: 'pickup', expiresAt: new Date('nope') },
    ],
  ])('is null for %s, so no job is queued', (_label, order) => {
    expect(pickupReminderAt(order)).toBeNull();
  });
});
