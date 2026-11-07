/**
 * The codes the API refuses with (403) while a kill switch is off
 * (`apps/food-waste-backend/src/app-config/feature-flags.ts`). An app that
 * gets one refetches `GET config/features` so it stops offering the feature,
 * and shows the message the API sent in the caller's language.
 */
export const FEATURE_SWITCH_ERROR_CODES = Object.freeze([
  'DELIVERY_UNAVAILABLE',
  'GOOGLE_SIGN_IN_UNAVAILABLE',
  'GOOGLE_SIGNUP_UNAVAILABLE',
  'SIGNUPS_PAUSED',
] as const);

export type FeatureSwitchErrorCode = (typeof FEATURE_SWITCH_ERROR_CODES)[number];
