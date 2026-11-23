import { mfaSecretsAtRest } from './mfa-secrets-at-rest';
import { orderLineImpactV2 } from './order-line-impact-v2';
import { publicStoreIdentity } from './public-store-identity';
import type { ReleaseStep } from './release-step';

/**
 * Every step the release step runs on every deploy, after the data
 * migrations (database/release-steps/release-step.ts). A step converges data
 * towards a setting; a one-off change is a migration instead.
 */
export const RELEASE_STEPS: readonly ReleaseStep[] = [
  mfaSecretsAtRest,
  publicStoreIdentity,
  orderLineImpactV2,
];
