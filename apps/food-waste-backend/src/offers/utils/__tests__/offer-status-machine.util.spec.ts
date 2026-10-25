import { OfferStatus } from '../../schemas/offer.schema';
import { judgedStatus, OFFER_STATUS_RULES, ruleFor } from '../offer-status-machine.util';

const STATUSES = Object.values(OfferStatus);

describe('offer status machine', () => {
  it('has a rule for every offer status', () => {
    expect(Object.keys(OFFER_STATUS_RULES).sort()).toEqual([...STATUSES].sort());
  });

  describe.each(STATUSES)('the %s rule', status => {
    const rule = OFFER_STATUS_RULES[status];

    it('names its answer when it refuses anything', () => {
      const refusesSomething = !rule.windowMayMove || STATUSES.some(to => !rule.next.has(to));
      expect({ refusesSomething, named: rule.refusal !== null }).toEqual({
        refusesSomething,
        named: refusesSomething,
      });
    });

    it('only moves to known statuses', () => {
      expect([...rule.next].filter(to => !STATUSES.some(s => s === to))).toEqual([]);
    });
  });

  it('an expired offer cannot reach a status whose window may move: new dates are a reactivation', () => {
    const exits = [...OFFER_STATUS_RULES[OfferStatus.EXPIRED].next].filter(
      to => ruleFor(to).windowMayMove,
    );
    expect(exits).toEqual([]);
  });

  it('a cancelled offer reaches such a status only by going back on sale in its own window', () => {
    const exits = [...OFFER_STATUS_RULES[OfferStatus.CANCELLED].next].filter(
      to => ruleFor(to).windowMayMove,
    );
    expect(exits).toEqual([OfferStatus.ACTIVE]);
  });

  it('reactivation applies to expired, cancelled and sold-out offers only', () => {
    expect(STATUSES.filter(status => OFFER_STATUS_RULES[status].reactivatable).sort()).toEqual(
      [OfferStatus.CANCELLED, OfferStatus.EXPIRED, OfferStatus.SOLD_OUT].sort(),
    );
  });

  describe('judgedStatus', () => {
    it.each([OfferStatus.ACTIVE, OfferStatus.SOLD_OUT])(
      '%s past its window is judged as expired, in its window as itself',
      status => {
        expect(judgedStatus(status, false)).toBe(OfferStatus.EXPIRED);
        expect(judgedStatus(status, true)).toBe(status);
      },
    );

    it.each([OfferStatus.DRAFT, OfferStatus.EXPIRED, OfferStatus.CANCELLED, OfferStatus.SUSPENDED])(
      '%s is judged as itself whatever its window',
      status => {
        expect(judgedStatus(status, false)).toBe(status);
        expect(judgedStatus(status, true)).toBe(status);
      },
    );
  });

  describe('a stored status outside the enum', () => {
    it.each([undefined, null, 'archived', 42])('%p is allowed nothing', status => {
      const rule = ruleFor(status);
      expect({
        next: [...rule.next],
        windowMayMove: rule.windowMayMove,
        reactivatable: rule.reactivatable,
      }).toEqual({ next: [], windowMayMove: false, reactivatable: false });
    });
  });
});
