/**
 * The backend names a push's trigger; the app maps it to a screen from
 * NOTIFICATION_ROUTES (packages/shared). This spec checks that every trigger in
 * that registry is a backend NotificationTrigger, and that favorite_back files
 * its stored record under OFFERS: getChannelFromTrigger falls back to ADMIN, so
 * a trigger missing from its map would be filed among the admin notices.
 */
import {
  NOTIFICATION_ROUTES,
  NotificationTriggerName,
  type NotificationRouteTrigger,
} from '@foodwaste/shared';

import { worstCaseCases } from '../engine/messages/favorite-back/favorite-back.fixtures';
import { MESSAGE_CATALOGUE } from '../engine/messages/message-catalogue';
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

  /** A typed sample per route: a trigger added to the registry without one fails to compile. */
  const SAMPLE_FACTS: Record<NotificationRouteTrigger, unknown> = {
    favorite_back: { ...worstCaseCases()[0]?.facts, offerId: '64b7f0c2a1b2c3d4e5f60718' },
  };

  it.each(Object.keys(NOTIFICATION_ROUTES) as NotificationRouteTrigger[])(
    '%s: the push carries exactly the params its screen reads',
    trigger => {
      const message = MESSAGE_CATALOGUE.find(entry => entry.type === trigger);
      if (message === undefined) {
        throw new Error(`no catalogue message for ${trigger}`);
      }
      const link = message.deepLink(SAMPLE_FACTS[trigger] as never);

      expect(link.trigger).toBe(trigger);
      expect(Object.keys(link.params).sort()).toEqual(
        [...NOTIFICATION_ROUTES[trigger].params].sort(),
      );
      expect(Object.values(link.params).every(value => value.length > 0)).toBe(true);
    },
  );

  it('every catalogue message opens a registered route', () => {
    expect(
      MESSAGE_CATALOGUE.map(message => message.type).filter(type => !(type in NOTIFICATION_ROUTES)),
    ).toEqual([]);
  });

  it('the catalogue is exactly favorite_back: one message in this release (spec task 5)', () => {
    expect(MESSAGE_CATALOGUE.map(message => message.type)).toEqual(['favorite_back']);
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
