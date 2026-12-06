import { DEFAULT_ENGINE_SETTINGS, type EngineSettings } from '../../../settings/engine-settings';
import type { FactsResult, FavoriteBackFacts } from '../favorite-back.facts';
import { checkFavoriteBackOffer } from '../favorite-back.offer-check';

const NOW = new Date('2026-10-29T10:00:00.000Z');
const MINUTE = 60_000;

const factsUntil = (until: Date): FavoriteBackFacts => ({
  offerId: '64b7f0c2a1b2c3d4e5f60718',
  shopName: 'Chez Ali',
  establishmentType: 'bakery',
  newPrice: 7,
  oldPrice: 20,
  currency: 'TND',
  bagsLeft: 3,
  pickupFrom: new Date(NOW.getTime() - 60 * MINUTE),
  pickupUntil: until,
  ownerIds: [],
});

const check = (
  over: { featureOn?: boolean; settings?: Partial<EngineSettings>; read?: FactsResult } = {},
) => {
  const facts = jest.fn(
    () =>
      over.read ?? { ok: true as const, facts: factsUntil(new Date(NOW.getTime() + 180 * MINUTE)) },
  );
  const result = checkFavoriteBackOffer({
    featureOn: over.featureOn ?? true,
    settings: { ...DEFAULT_ENGINE_SETTINGS, ...over.settings },
    now: NOW,
    facts,
  });
  return { result, facts };
};

describe('checkFavoriteBackOffer (the engine and the preview share it)', () => {
  it('an orderable offer, everything on: the facts', async () => {
    const { result } = check();

    await expect(result).resolves.toMatchObject({ ok: true, facts: { shopName: 'Chez Ali' } });
  });

  it.each([
    ['the feature flag is off', { featureOn: false }],
    [
      'the admin switched the type off',
      {
        settings: {
          types: { favorite_back: { enabled: false }, price_reduced: { enabled: true } },
        },
      },
    ],
  ])('%s: type_disabled, and the offer is never read', async (_label, over) => {
    const { result, facts } = check(over);

    await expect(result).resolves.toEqual({ ok: false, reason: 'type_disabled' });
    expect(facts).not.toHaveBeenCalled();
  });

  it('passes on the facts refusal', async () => {
    const { result } = check({ read: { ok: false, reason: 'not_orderable' } });

    await expect(result).resolves.toEqual({ ok: false, reason: 'not_orderable' });
  });

  it.each([
    [29, { ok: false, reason: 'pickup_ending' }],
    [30, { ok: true }],
    [31, { ok: true }],
  ])(
    'pickup ending %p minutes from now, with a 30-minute cutoff',
    async (minutesLeft, expected) => {
      const until = new Date(NOW.getTime() + minutesLeft * MINUTE);
      const { result } = check({
        settings: { minMinutesBeforePickupEnds: 30 },
        read: { ok: true, facts: factsUntil(until) },
      });

      await expect(result).resolves.toMatchObject(expected);
    },
  );

  it('applies the cutoff the admin saved, not the default', async () => {
    const until = new Date(NOW.getTime() + 90 * MINUTE);
    const { result } = check({
      settings: { minMinutesBeforePickupEnds: 120 },
      read: { ok: true, facts: factsUntil(until) },
    });

    await expect(result).resolves.toEqual({ ok: false, reason: 'pickup_ending' });
  });
});
