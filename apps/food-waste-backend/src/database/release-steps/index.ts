import { defaultBagListings } from './default-bag-listings';
import { establishmentDocumentsPrivate } from './establishment-documents-private';
import { mfaSecretsAtRest } from './mfa-secrets-at-rest';
import { orderLineImpact } from './order-line-impact';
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
  orderLineImpact,
  establishmentDocumentsPrivate,
  defaultBagListings,
];
