import { StackActions, StackRouter } from '@react-navigation/native';

import { planProfileTabPress } from '../profileTabPress';

import type {
  NavigationState,
  ParamListBase,
  Route,
  StackNavigationState,
} from '@react-navigation/native';

const TABS = ['Home', 'Search', 'Favorites', 'Orders', 'Profile'] as const;
const PROFILE_INDEX = TABS.indexOf('Profile');

const profileStack = (screens: readonly string[]): StackNavigationState<ParamListBase> => ({
  key: 'profile-stack',
  index: screens.length - 1,
  routeNames: ['ProfileMain', 'Settings', 'Privacy'],
  routes: screens.map(name => ({ key: `${name}-key`, name })),
  type: 'stack',
  stale: false,
  preloadedRoutes: [],
});

const tabState = (
  focused: number,
  stack?: StackNavigationState<ParamListBase>,
): NavigationState => ({
  key: 'tabs',
  index: focused,
  routeNames: [...TABS],
  routes: TABS.map((name): Route<string> & { state?: NavigationState } => ({
    key: `${name}-tab`,
    name,
    ...(name === 'Profile' && stack ? { state: stack } : {}),
  })),
  type: 'tab',
  stale: false,
});

/** What the real stack router does with the popToTop the plan asks for. */
const popToTopResult = (stack: StackNavigationState<ParamListBase>) =>
  StackRouter({}).getStateForAction(stack, StackActions.popToTop(), {
    routeNames: stack.routeNames,
    routeParamList: {},
    routeGetIdList: {},
  });

describe('planProfileTabPress', () => {
  it('leaves a press on the Profile root to the tab bar', () => {
    expect(planProfileTabPress(tabState(PROFILE_INDEX, profileStack(['ProfileMain'])))).toEqual({
      kind: 'default',
    });
  });

  it('leaves the press alone when the tabs hold no Profile route', () => {
    const state: NavigationState = { ...tabState(0), routes: tabState(0).routes.slice(0, 4) };
    expect(planProfileTabPress(state)).toEqual({ kind: 'default' });
  });

  it.each([
    ['never opened, so no stack state yet', undefined],
    ['opened and left at its root', profileStack(['ProfileMain'])],
  ])('switches from another tab without a pop when Profile was %s', (_, stack) => {
    expect(planProfileTabPress(tabState(0, stack))).toEqual({
      kind: 'navigate',
      popToTopTarget: undefined,
    });
  });

  it('a pop at the root is one no navigator handles, which is why it is not sent', () => {
    // The reason for the guard: React Navigation reports "The action
    // 'POP_TO_TOP' was not handled by any navigator" for exactly this.
    expect(popToTopResult(profileStack(['ProfileMain']))).toBeNull();
  });

  it.each([
    ['from another tab', 0],
    ['from Profile itself', PROFILE_INDEX],
  ])('pops a deep Profile stack to its root %s', (_, focused) => {
    const stack = profileStack(['ProfileMain', 'Settings', 'Privacy']);
    const plan = planProfileTabPress(tabState(focused, stack));

    expect(plan).toEqual({ kind: 'navigate', popToTopTarget: 'profile-stack' });
    // The router really handles it and lands on the root screen.
    const popped = popToTopResult(stack);
    expect(popped?.index).toBe(0);
    expect(popped?.routes.map(r => r.name)).toEqual(['ProfileMain']);
  });
});
