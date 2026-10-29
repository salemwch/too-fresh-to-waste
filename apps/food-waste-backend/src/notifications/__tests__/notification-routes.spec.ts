/**
 * The backend names a push's trigger; the app maps it to a screen from
 * NOTIFICATION_ROUTES (packages/shared). This spec checks that every trigger in
 * that registry is a backend NotificationTrigger, and that favorite_back files
 * its stored record under OFFERS: getChannelFromTrigger falls back to ADMIN, so
 * a trigger missing from its map would be filed among the admin notices.
 */
import { NOTIFICATION_ROUTES, NotificationTriggerName } from '@foodwaste/shared';

import { NotificationService } from '../services/notification.service';
import { NotificationChannel, NotificationTrigger } from '../types/notification.types';

describe('notification routes', () => {
  it('every registry trigger is a backend NotificationTrigger', () => {
    const triggers = new Set<string>(Object.values(NotificationTrigger));
    expect(Object.keys(NOTIFICATION_ROUTES).filter(trigger => !triggers.has(trigger))).toEqual([]);
  });

  it('favorite_back names the same value on both sides', () => {
    expect(NotificationTrigger.FAVORITE_BACK).toBe(NotificationTriggerName.FAVORITE_BACK);
  });

  it('favorite_back opens the offer it names', () => {
    expect(NOTIFICATION_ROUTES.favorite_back).toEqual({
      screen: 'OfferDetails',
      params: ['offerId'],
    });
  });

  it('favorite_back is an offers notification, not an admin one', () => {
    const service = Object.create(NotificationService.prototype) as {
      getChannelFromTrigger(trigger: string): NotificationChannel;
    };
    expect(service.getChannelFromTrigger(NotificationTrigger.FAVORITE_BACK)).toBe(
      NotificationChannel.OFFERS,
    );
  });
});
