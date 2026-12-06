/**
 * navigateFromNotification - where a tapped push lands. The trigger comes in
 * the push's data; a trigger with no route of its own lands on Home.
 */
import { NOTIFICATION_ROUTES } from '@foodwaste/shared';

import { navigateFromNotification, navigationRef } from '../navigationRef';

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

interface ResetAction {
  type: string;
  payload: {
    routes: { name: string; state?: { routes: { name: string; params?: object }[] } }[];
  };
}

const lastReset = (): ResetAction =>
  (navigationRef.dispatch as jest.Mock).mock.calls.at(-1)?.[0] as ResetAction;

const landing = (): string[] => {
  const action = (navigationRef.dispatch as jest.Mock).mock.calls.at(-1)?.[0] as ResetAction;
  const [root] = action.payload.routes;
  return [root?.name ?? '', ...(root?.state?.routes.map(r => r.name) ?? [])];
};

beforeEach(() => {
  jest.spyOn(navigationRef, 'isReady').mockReturnValue(true);
  jest.spyOn(navigationRef, 'dispatch').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('navigateFromNotification', () => {
  it('opens the leaderboard for the last-week qualify reminder', () => {
    navigateFromNotification({ trigger: 'season_qualify_reminder' });

    expect(landing()).toEqual(['MainStack', 'MainTabs', 'Leaderboard']);
  });

  it('opens My Points when a post link was approved or refused', () => {
    navigateFromNotification({ trigger: 'social_post_decided' });

    expect(landing()).toEqual(['MainStack', 'MainTabs', 'Loyalty']);
    // With the Write Review sheet open, where the link box shows the decision.
    const loyalty = lastReset().payload.routes[0]?.state?.routes.at(-1);
    expect(loyalty?.params).toEqual({ openWriteReview: true });
  });

  it("opens the driver's deliveries when an accepted delivery was cancelled", () => {
    navigateFromNotification({
      trigger: 'driver_order_cancelled',
      orderId: '0123456789abcdef01234567',
    });

    expect(landing()).toEqual(['DriverStack', 'DriverOrdersList']);
  });

  it('lands on Home for a trigger it has no route for', () => {
    navigateFromNotification({ trigger: 'not_a_trigger' });

    expect(landing()).toEqual(['MainStack']);
  });

  it('does nothing before the navigator is ready', () => {
    jest.spyOn(navigationRef, 'isReady').mockReturnValue(false);

    navigateFromNotification({ trigger: 'season_qualify_reminder' });

    expect(navigationRef.dispatch).not.toHaveBeenCalled();
  });
});

describe('the shared notification route registry', () => {
  const OFFER_ID = '0123456789abcdef01234567';

  it.each(Object.entries(NOTIFICATION_ROUTES))(
    '%s lands on the screen the registry names, with its id',
    (trigger, route) => {
      navigateFromNotification({ trigger, offerId: OFFER_ID });

      expect(landing()).toEqual(['MainStack', 'MainTabs', route.screen]);
      const { from, ...pushParams } = (lastReset().payload.routes[0]?.state?.routes.at(-1)
        ?.params ?? {}) as Record<string, unknown>;
      expect(pushParams).toEqual({ offerId: OFFER_ID });
      // The registry names the params the push sends: one that names others fails here.
      expect(Object.keys(pushParams).sort()).toEqual([...route.params].sort());
      // The app adds which push opened the screen; the push itself never sends it.
      expect(from).toBe(trigger);
    },
  );

  it('favorite_back opens OfferDetails marked as opened from that push', () => {
    navigateFromNotification({
      trigger: 'favorite_back',
      offerId: OFFER_ID,
      sendId: '0123456789abcdef01234568',
    });

    const params = lastReset().payload.routes[0]?.state?.routes.at(-1)?.params;
    expect(params).toEqual({ offerId: OFFER_ID, from: 'favorite_back' });
  });

  it('new_offer_nearby opens OfferDetails without the favorite_back marker', () => {
    navigateFromNotification({ trigger: 'new_offer_nearby', offerId: OFFER_ID });

    const params = lastReset().payload.routes[0]?.state?.routes.at(-1)?.params;
    expect(params).toEqual({ offerId: OFFER_ID });
  });

  it.each([
    ['missing', undefined],
    ['not an object id', 'abc'],
    ['a prefix before the id', 'x0123456789abcdef01234567'],
    ['an id with a path after it', '0123456789abcdef01234567/../x'],
  ])('favorite_back with an offer id %s never opens an offer page', (_c, offerId) => {
    navigateFromNotification({ trigger: 'favorite_back', ...(offerId ? { offerId } : {}) });

    expect(landing()).not.toContain('OfferDetails');
  });

  it('price_reduced opens OfferDetails marked as opened from that push, never as favorite_back', () => {
    navigateFromNotification({
      trigger: 'price_reduced',
      offerId: OFFER_ID,
      sendId: '0123456789abcdef01234568',
    });

    const params = lastReset().payload.routes[0]?.state?.routes.at(-1)?.params;
    expect(params).toEqual({ offerId: OFFER_ID, from: 'price_reduced' });
  });

  it.each([
    ['missing', undefined],
    ['not an object id', 'abc'],
    ['an id with a path after it', '0123456789abcdef01234567/../x'],
  ])('price_reduced with an offer id %s never opens an offer page', (_c, offerId) => {
    navigateFromNotification({ trigger: 'price_reduced', ...(offerId ? { offerId } : {}) });

    expect(landing()).toEqual(['MainStack']);
  });
});
