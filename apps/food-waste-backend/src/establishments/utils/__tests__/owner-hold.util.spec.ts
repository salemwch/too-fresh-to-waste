/**
 * The one rule for a shop whose owner's account does not let it trade
 * (`ownerLetsShopTrade`), driven over every `UserStatus` from one table, with
 * and without a closure (`deletedAt`); how the paths that put an offer on
 * sale read it (`heldForOwner`), what a hold records (`heldStatusOf`), and the
 * sale claim's refusal for a held shop (`assertNoOwnerHold`). What each
 * reader does with them is proven against real MongoDB in
 * `availability/__tests__/owner-hold.integration.spec.ts`; the aggregation
 * twin (`ownerTradesExpr`) is proven there by the catch-up.
 */
import { UserStatus } from '@foodwaste/shared';
import { ForbiddenException } from '@nestjs/common';

import { appError } from '../../../common/errors';
import {
  assertNoOwnerHold,
  isOwnerHoldRefusal,
  ownerHoldRefusal,
} from '../../../offers/utils/publish-gate.util';
import { heldForOwner, heldStatusOf, ownerLetsShopTrade } from '../owner-hold.util';

const CLOSED_AT = new Date('2026-12-01T00:00:00Z');

describe('ownerLetsShopTrade', () => {
  const TABLE = Object.values(UserStatus).map(status => [status, status === UserStatus.ACTIVE]);

  it.each(TABLE)('owner %s, not closed: trades %s', (status, trades) => {
    expect(ownerLetsShopTrade({ status })).toBe(trades);
    expect(ownerLetsShopTrade({ status, deletedAt: null })).toBe(trades);
  });

  it.each(Object.values(UserStatus))('owner %s, closed (deletedAt set): does not trade', status => {
    expect(ownerLetsShopTrade({ status, deletedAt: CLOSED_AT })).toBe(false);
  });

  it.each([
    ['an owner who cannot be found', null],
    ['no owner read at all', undefined],
    ['a status that is not a string', { status: 1 }],
    ['a status in another case', { status: 'ACTIVE' }],
    ['no status', {}],
  ])('%s: does not trade', (_label, owner) => {
    expect(ownerLetsShopTrade(owner)).toBe(false);
  });
});

describe('heldForOwner', () => {
  const HOLD = { at: CLOSED_AT, status: UserStatus.SUSPENDED };

  it.each([
    ['ACTIVE owner, stale hold: not held', { status: UserStatus.ACTIVE }, HOLD, false],
    ['ACTIVE owner, no hold: not held', { status: UserStatus.ACTIVE }, null, false],
    ['SUSPENDED owner, hold not written yet: held', { status: UserStatus.SUSPENDED }, null, true],
    ['SUSPENDED owner, held: held', { status: UserStatus.SUSPENDED }, HOLD, true],
    [
      'ACTIVE owner closed by older code: held',
      { status: UserStatus.ACTIVE, deletedAt: CLOSED_AT },
      null,
      true,
    ],
  ])('%s', (_label, owner, hold, held) => {
    expect(heldForOwner(owner, hold)).toBe(held);
  });

  it('no owner on file: the stored hold decides', () => {
    expect(heldForOwner(null, HOLD)).toBe(true);
    expect(heldForOwner(null, null)).toBe(false);
  });
});

describe('heldStatusOf', () => {
  it.each([
    ['the status', { status: UserStatus.SUSPENDED }, UserStatus.SUSPENDED],
    [
      'DELETED for a closed row that still says ACTIVE',
      { status: UserStatus.ACTIVE, deletedAt: CLOSED_AT },
      UserStatus.DELETED,
    ],
    [
      'the closed status itself',
      { status: UserStatus.ANONYMIZED, deletedAt: CLOSED_AT },
      UserStatus.ANONYMIZED,
    ],
    ['missing for no owner', null, 'missing'],
    ['missing for a status that is not a string', { status: 3 }, 'missing'],
  ])('records %s', (_label, owner, recorded) => {
    expect(heldStatusOf(owner)).toBe(recorded);
  });
});

describe('assertNoOwnerHold', () => {
  it("refuses a held shop with ESTABLISHMENT_SUSPENDED, marked as the hold's", () => {
    let thrown: unknown;
    try {
      assertNoOwnerHold({ ownerHold: { at: new Date() } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ForbiddenException);
    expect((thrown as ForbiddenException).getResponse()).toMatchObject({
      code: 'ESTABLISHMENT_SUSPENDED',
      details: { ownerHold: true },
    });
    expect(isOwnerHoldRefusal(thrown)).toBe(true);
  });

  it.each([
    ['no hold', {}],
    ['a hold cleared to null', { ownerHold: null }],
  ])('lets a shop with %s through', (_label, store) => {
    expect(() => {
      assertNoOwnerHold(store);
    }).not.toThrow();
  });

  it("tells the hold's refusal from an administrator's suspension", () => {
    expect(isOwnerHoldRefusal(ownerHoldRefusal())).toBe(true);
    expect(isOwnerHoldRefusal(new ForbiddenException(appError('ESTABLISHMENT_SUSPENDED')))).toBe(
      false,
    );
    expect(isOwnerHoldRefusal(new Error('ESTABLISHMENT_SUSPENDED'))).toBe(false);
  });
});
