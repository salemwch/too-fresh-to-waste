import type { EngineSettings } from '../../settings/engine-settings';

import type { EngineOfferCheckReason } from '@foodwaste/shared';

import type { FactsResult, FavoriteBackFacts } from './favorite-back.facts';

type OfferCheckReason = EngineOfferCheckReason;

export type OfferCheck =
  { ok: true; facts: FavoriteBackFacts } | { ok: false; reason: OfferCheckReason };

export interface OfferCheckInput {
  /** FEATURE_FAVORITE_BACK is exactly "true". */
  featureOn: boolean;
  settings: EngineSettings;
  now: Date;
  /** Read only once the switches allow a send: the engine skips the reads for a type turned off. */
  facts: () => Promise<FactsResult> | FactsResult;
}

/**
 * Whether a favourite-back push about this offer may go now, before anything
 * about the person: the feature flag and the admin's type switch, the offer's
 * facts (orderable now), and the pickup cutoff (`minMinutesBeforePickupEnds`).
 * The one copy of these rules: the engine's check and the admin's offer
 * preview both call it, so the preview's "sendable now" is the send's answer.
 */
export async function checkFavoriteBackOffer(input: OfferCheckInput): Promise<OfferCheck> {
  const { settings, now } = input;
  if (!input.featureOn || !settings.types.favorite_back.enabled) {
    return { ok: false, reason: 'type_disabled' };
  }
  const read = await input.facts();
  if (!read.ok) {
    return read;
  }
  if (pickupEndsTooSoon(read.facts.pickupUntil, now, settings)) {
    return { ok: false, reason: 'pickup_ending' };
  }
  return read;
}

/**
 * The send cutoff: the pickup window ends less than
 * `minMinutesBeforePickupEnds` from now. Dispatch (above) and wave planning
 * both stop on it.
 */
export function pickupEndsTooSoon(
  pickupUntil: Date,
  now: Date,
  settings: Pick<EngineSettings, 'minMinutesBeforePickupEnds'>,
): boolean {
  return pickupUntil.getTime() - now.getTime() < settings.minMinutesBeforePickupEnds * 60_000;
}
