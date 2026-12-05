/**
 * The publish gate refuses only with `PUBLISH_GATE_ERROR_CODES`, the list the
 * clients map to their own copy (`@foodwaste/shared`). This is the direction
 * `common/errors/__tests__/shared-error-codes.spec.ts` cannot see from
 * `common` (which checks each code has a message in en / fr / ar): a refusal
 * added to the gate but not to the list fails here, and so does a listed code
 * the gate never answers.
 */
import { ForbiddenException } from '@nestjs/common';
import { EstablishmentStatus, PUBLISH_GATE_ERROR_CODES } from '@foodwaste/shared';

import {
  assertCanPublish,
  assertPublishingNotStopped,
  publishingDayOf,
  type PublishGateInput,
} from '../utils/publish-gate.util';

describe('the publish gate refuses only with PUBLISH_GATE_ERROR_CODES', () => {
  // The other direction, driven through the gate itself: every way a shop
  // can be refused a publication (and a Surprise Bag day records the code
  // on its `failure`), so a refusal added to the gate but not to the shared
  // list fails here instead of reaching the dashboard as an unknown code.
  const NOW = new Date('2026-12-03T10:00:00.000Z');
  const PAST = new Date('2026-12-01T10:00:00.000Z');
  const FUTURE = new Date('2027-01-01T10:00:00.000Z');
  const TRADING: PublishGateInput = {
    status: EstablishmentStatus.ACTIVE,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: FUTURE,
  };
  const REFUSED: ReadonlyArray<[string, PublishGateInput]> = [
    ...Object.values(EstablishmentStatus)
      .filter(status => status !== EstablishmentStatus.ACTIVE)
      .map((status): [string, PublishGateInput] => [`status ${status}`, { ...TRADING, status }]),
    ['a trial that ended', { ...TRADING, subscriptionStatus: 'trial', trialEndsAt: PAST }],
    ['a paid period that ended', { ...TRADING, subscriptionExpiresAt: PAST }],
    ['a subscription the scan suspended', { ...TRADING, subscriptionStatus: 'suspended' }],
    ['the shop paused its orders', { ...TRADING, ordersPause: { at: PAST } }],
    [
      'an administrator stopped it today',
      { ...TRADING, publishingStop: { date: publishingDayOf(NOW) } },
    ],
  ];

  function refusalOf(shop: PublishGateInput): unknown {
    try {
      assertCanPublish(shop, NOW);
      assertPublishingNotStopped(shop, NOW);
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      return ((error as ForbiddenException).getResponse() as { code?: unknown }).code;
    }
    return null;
  }

  it('a trading shop is not refused (the cases below are refusals, not noise)', () => {
    expect(refusalOf(TRADING)).toBeNull();
  });

  it.each(REFUSED)('%s is refused with a shared code', (_name, shop) => {
    expect(PUBLISH_GATE_ERROR_CODES).toContain(refusalOf(shop));
  });

  it('every shared code is one the gate refuses with', () => {
    const thrown = new Set(REFUSED.map(([, shop]) => refusalOf(shop)));
    expect([...thrown].sort()).toEqual([...PUBLISH_GATE_ERROR_CODES].sort());
  });
});
