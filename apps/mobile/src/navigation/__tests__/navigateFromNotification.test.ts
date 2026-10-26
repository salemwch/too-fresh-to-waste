/**
 * navigateFromNotification - where a tapped push lands. The trigger comes in
 * the push's data; a trigger with no route of its own lands on Home.
 */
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
