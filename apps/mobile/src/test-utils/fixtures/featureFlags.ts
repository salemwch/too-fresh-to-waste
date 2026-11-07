/**
 * `useFeatureFlags` answers for screen tests that mock the hook.
 *
 * A mock that lists only the fields one test cares about leaves the others
 * `undefined`, and a kill switch that is `undefined` reads as off: the screen
 * hides delivery or Google while the test thinks it is testing the normal
 * case. Start from this and override what the test is about.
 */

import type { FeatureFlags } from '@/hooks/useFeatureFlags';

export const makeFeatureFlags = (overrides: Partial<FeatureFlags> = {}): FeatureFlags => ({
  onlinePayment: false,
  deliveryOrders: true,
  googleSignIn: true,
  googleSignup: true,
  newSignups: true,
  ...overrides,
});
