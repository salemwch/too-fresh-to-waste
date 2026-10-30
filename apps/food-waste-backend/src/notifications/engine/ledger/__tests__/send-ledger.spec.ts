import { CronLockTtl } from '../../../../common/constants/cron-lock.constant';
import {
  CLAIMABLE_STATUSES,
  DISPATCH_LEASE_MS,
  DISPATCH_TIMEOUT_MS,
  dispatchVerdictOf,
  KEY_RELEASING_STATUSES,
  MAX_CLAIMS,
  MAX_DISPATCHES,
  mayHaveShownBy,
  RETRY_DELAYS_MS,
  SEND_LEASE_MS,
  SEND_STATUSES,
  sendKeyOf,
  SWEEP_BATCH,
  SWEEP_BUDGET_MS,
  TERMINAL_SEND_STATUSES,
  tunisDayOf,
} from '../send-ledger';

import type { DeviceResultKind } from '../../../utils/push-device-result.util';

const devices = (...results: DeviceResultKind[]) =>
  results.map((result, i) => ({ tokenHash: `h${i}`, result }));

describe('send ledger', () => {
  it('every status is either claimable, held by a worker, or terminal; only skipped and failed give the key back', () => {
    const working = ['processing', 'dispatching'];
    expect([...SEND_STATUSES].sort()).toEqual(
      [...new Set([...CLAIMABLE_STATUSES, ...working, ...TERMINAL_SEND_STATUSES])].sort(),
    );
    expect(TERMINAL_SEND_STATUSES.filter(s => CLAIMABLE_STATUSES.includes(s))).toEqual([]);
    expect([...KEY_RELEASING_STATUSES].sort()).toEqual(['failed', 'skipped']);
  });

  it('retries after 1 and then 5 minutes, three dispatches in all', () => {
    expect(RETRY_DELAYS_MS).toEqual([60_000, 300_000]);
    expect(MAX_DISPATCHES).toBe(3);
  });

  it('gives a row up after ten claims in all', () => {
    expect(MAX_CLAIMS).toBe(10);
  });

  it("waits a minute for each device's answer: with the claim's lease before it, the result lands inside the dispatch lease", () => {
    expect(DISPATCH_TIMEOUT_MS).toBe(60_000);
    expect(SEND_LEASE_MS + DISPATCH_TIMEOUT_MS).toBeLessThan(DISPATCH_LEASE_MS);
  });

  it('the sweep reads 200 rows a page and stops paging after a minute, inside its lock', () => {
    expect(SWEEP_BATCH).toBe(200);
    expect(SWEEP_BUDGET_MS).toBe(60_000);
    expect(SWEEP_BUDGET_MS).toBeLessThan(CronLockTtl.QUICK);
  });

  it.each([
    [devices('accepted', 'invalid', 'transient', 'ambiguous'), 'sent'],
    [devices('invalid', 'transient', 'ambiguous'), 'transient'],
    [devices('transient'), 'transient'],
    [devices('ambiguous', 'invalid'), 'ambiguous'],
    [devices('invalid', 'error'), 'rejected'],
    [[], 'no_device'],
  ])('%j -> %s', (answers, verdict) => {
    expect(dispatchVerdictOf(answers)).toBe(verdict);
  });

  it.each([
    [devices('transient', 'ambiguous'), true],
    [devices('ambiguous'), true],
    [devices('accepted', 'invalid', 'transient', 'error'), false],
    [[], false],
  ])('%j may have shown it: %s', (answers, shown) => {
    expect(mayHaveShownBy(answers)).toBe(shown);
  });

  it('keys a send on the Tunis day', () => {
    // 23:30 UTC on the 29th is 00:30 in Tunis on the 30th.
    expect(sendKeyOf('favorite_back', 'u1', 'o1', new Date('2026-10-29T23:30:00.000Z'))).toBe(
      'favorite_back:u1:o1:2026-10-30',
    );
    expect(sendKeyOf('favorite_back', 'u1', 'o1', new Date('2026-10-29T22:59:59.999Z'))).toBe(
      'favorite_back:u1:o1:2026-10-29',
    );
  });

  it('refuses an instant that is not one', () => {
    expect(() => tunisDayOf(new Date(Number.NaN))).toThrow('no Tunis day');
  });
});
