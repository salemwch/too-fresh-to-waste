import { OfferStatus } from '../../schemas/offer.schema';
import {
  judgedStatus,
  OFFER_STATUS_RULES,
  pauseRefusal,
  resumeRefusal,
  ruleFor,
} from '../offer-status-machine.util';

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
    it.each([OfferStatus.ACTIVE, OfferStatus.SOLD_OUT, OfferStatus.SUSPENDED])(
      '%s past its window is judged as expired, in its window as itself',
      status => {
        expect(judgedStatus(status, false)).toBe(OfferStatus.EXPIRED);
        expect(judgedStatus(status, true)).toBe(status);
      },
    );

    it.each([OfferStatus.DRAFT, OfferStatus.EXPIRED, OfferStatus.CANCELLED])(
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

  // The rules `PATCH /offers/:id/pause` and `/resume` refuse by, and today's
  // bags list Pause sale / Resume sale by: every status, in and past its window.
  describe('pausing and resuming, by status and window', () => {
    const OPEN = new Date(Date.now() + 60 * 60 * 1000);
    const PAST = new Date(Date.now() - 1000);
    const PAUSE: Record<OfferStatus, [unknown, unknown]> = {
      [OfferStatus.DRAFT]: ['OFFER_PAUSE_NOT_ALLOWED', 'OFFER_PAUSE_NOT_ALLOWED'],
      [OfferStatus.ACTIVE]: [null, 'OFFER_WINDOW_PASSED'],
      [OfferStatus.SOLD_OUT]: [null, 'OFFER_WINDOW_PASSED'],
      [OfferStatus.PAUSED]: ['OFFER_STATE_UNCHANGED', 'OFFER_WINDOW_PASSED'],
      [OfferStatus.SUSPENDED]: ['OFFER_SUSPENDED', 'OFFER_SUSPENDED'],
      [OfferStatus.EXPIRED]: ['OFFER_WINDOW_PASSED', 'OFFER_WINDOW_PASSED'],
      [OfferStatus.CANCELLED]: ['OFFER_PAUSE_NOT_ALLOWED', 'OFFER_PAUSE_NOT_ALLOWED'],
    };

    it.each(STATUSES)('%s: pause', status => {
      expect([
        pauseRefusal({ status, availableUntil: OPEN }),
        pauseRefusal({ status, availableUntil: PAST }),
      ]).toEqual(PAUSE[status]);
    });

    it.each(STATUSES)('%s: resume', status => {
      const paused = status === OfferStatus.PAUSED;
      expect([
        resumeRefusal({ status, availableUntil: OPEN }),
        resumeRefusal({ status, availableUntil: PAST }),
      ]).toEqual(paused ? [null, 'OFFER_WINDOW_PASSED'] : ['OFFER_NOT_PAUSED', 'OFFER_NOT_PAUSED']);
    });

    it('a status outside the enum is never paused nor resumed', () => {
      expect(pauseRefusal({ status: 'archived', availableUntil: OPEN })).toBe(
        'OFFER_PAUSE_NOT_ALLOWED',
      );
      expect(resumeRefusal({ status: 'archived', availableUntil: OPEN })).toBe('OFFER_NOT_PAUSED');
    });
  });
});
