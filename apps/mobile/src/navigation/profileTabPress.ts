import type { NavigationState } from '@react-navigation/native';

/**
 * What a press on the Profile tab does.
 *
 * - `default`: Profile is already showing its root screen, so the tab bar's own
 *   handling is enough.
 * - `navigate`: switch to Profile. `popToTopTarget` is the Profile stack's key
 *   when it has screens above its root to pop first.
 */
export type ProfileTabPress =
  { kind: 'default' } | { kind: 'navigate'; popToTopTarget: string | undefined };

export const planProfileTabPress = (state: NavigationState): ProfileTabPress => {
  const profileIndex = state.routes.findIndex(route => route.name === 'Profile');
  const profileRoute = state.routes[profileIndex];
  if (profileRoute === undefined) return { kind: 'default' };

  const profileStackDepth = profileRoute.state?.index ?? 0;
  if (state.index === profileIndex && profileStackDepth === 0) return { kind: 'default' };

  // A popToTop on a stack already at its root is handled by no navigator:
  // React Navigation warns in development and drops it in release. So it is
  // sent only when there is a screen to pop.
  const stackKey =
    profileRoute.state && 'key' in profileRoute.state ? profileRoute.state.key : undefined;

  return {
    kind: 'navigate',
    popToTopTarget: profileStackDepth > 0 && typeof stackKey === 'string' ? stackKey : undefined,
  };
};
