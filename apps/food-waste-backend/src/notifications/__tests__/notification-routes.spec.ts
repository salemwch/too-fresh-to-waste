/**
 * The backend names a push's trigger; the app maps it to a screen from
 * NOTIFICATION_ROUTES (packages/shared). This spec checks that every trigger in
 * that registry is a backend NotificationTrigger with a catalogue message and
 * an engine handler (`EngineMessageHandlers`, what the engine reads by a row's
 * type), and that each engine type files its stored record under OFFERS
 * (`TRIGGER_CHANNEL`).
 */
import {
  NOTIFICATION_ROUTES,
  NotificationTriggerName,
  type NotificationRouteTrigger,
} from '@foodwaste/shared';

import { EngineMessageHandlers } from '../engine/messages/engine-message-handlers';
import { worstCaseCases } from '../engine/messages/favorite-back/favorite-back.fixtures';
import { MESSAGE_CATALOGUE } from '../engine/messages/message-catalogue';
import { priceReducedWorstCases } from '../engine/messages/price-reduced/price-reduced.fixtures';
import { ENGINE_MESSAGE_TYPES } from '../engine/settings/engine-settings';
import { TRIGGER_CHANNEL } from '../preferences/send-preference';
import { NotificationChannel, NotificationTrigger } from '../types/notification.types';

describe('notification routes', () => {
  it('every registry trigger is a backend NotificationTrigger', () => {
    const triggers = new Set<string>(Object.values(NotificationTrigger));
    expect(Object.keys(NOTIFICATION_ROUTES).filter(trigger => !triggers.has(trigger))).toEqual([]);
  });

  it('favorite_back names the same value on both sides', () => {
    expect(NotificationTrigger.FAVORITE_BACK).toBe(NotificationTriggerName.FAVORITE_BACK);
  });

  it('price_reduced names the same value on both sides', () => {
    expect(NotificationTrigger.PRICE_REDUCED).toBe(NotificationTriggerName.PRICE_REDUCED);
  });

  it('price_reduced opens the offer it names', () => {
    expect(NOTIFICATION_ROUTES.price_reduced).toEqual({
      screen: 'OfferDetails',
      params: ['offerId'],
    });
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
    price_reduced: { ...priceReducedWorstCases()[0]?.facts, offerId: '64b7f0c2a1b2c3d4e5f60718' },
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

  it('the catalogue is exactly favorite_back and price_reduced', () => {
    expect(MESSAGE_CATALOGUE.map(message => message.type)).toEqual([
      'favorite_back',
      'price_reduced',
    ]);
  });

  describe('the engine handlers', () => {
    // The handlers only keep their dependencies; nothing here is called.
    const handlers = new EngineMessageHandlers(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    it('serve exactly the registered routes: a route or a type without a handler fails here', () => {
      expect(Object.keys(handlers.byType).sort()).toEqual(Object.keys(NOTIFICATION_ROUTES).sort());
    });

    it.each(MESSAGE_CATALOGUE.map(message => [message.type, message] as const))(
      '%s: the engine runs the catalogue definition itself',
      (type, message) => {
        expect(handlers.of(type)?.message).toBe(message);
      },
    );

    it('answer no handler for a type nobody serves, nor for an inherited key', () => {
      expect(handlers.of('not_a_type')).toBeUndefined();
      expect(handlers.of('toString')).toBeUndefined();
    });

    it('each have an admin switch in the engine settings', () => {
      expect([...ENGINE_MESSAGE_TYPES].sort()).toEqual(Object.keys(handlers.byType).sort());
    });
  });

  it.each([NotificationTrigger.FAVORITE_BACK, NotificationTrigger.PRICE_REDUCED])(
    '%s is an offers notification, not an admin one',
    trigger => {
      expect(TRIGGER_CHANNEL[trigger]).toBe(NotificationChannel.OFFERS);
    },
  );
});
