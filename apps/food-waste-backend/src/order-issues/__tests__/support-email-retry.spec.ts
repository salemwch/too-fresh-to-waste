import {
  SUPPORT_EMAIL_LEASE_MS,
  SUPPORT_EMAIL_RETRY_BASE_MS,
  SUPPORT_EMAIL_RETRY_MAX_MS,
  supportEmailRetryDelayMs,
} from '../support-case-mailer.service';

const MINUTE = 60 * 1000;

describe('supportEmailRetryDelayMs - the wait after a failed support email', () => {
  it.each([
    [1, 5],
    [2, 10],
    [3, 20],
    [4, 40],
    [5, 80],
    [6, 160],
    [7, 320],
    [8, 360],
    [9, 360],
    [100, 360],
    [10_000, 360],
  ])('after %i failed attempt(s) waits %i minutes', (attempts, minutes) => {
    expect(supportEmailRetryDelayMs(attempts)).toBe(minutes * MINUTE);
  });

  it('never returns less than the first delay, even for a count of 0 or below', () => {
    expect(supportEmailRetryDelayMs(0)).toBe(SUPPORT_EMAIL_RETRY_BASE_MS);
    expect(supportEmailRetryDelayMs(-3)).toBe(SUPPORT_EMAIL_RETRY_BASE_MS);
  });

  it('the first retry comes after the lease, so a failed try is never re-claimed early', () => {
    expect(supportEmailRetryDelayMs(1)).toBeGreaterThan(SUPPORT_EMAIL_LEASE_MS);
  });

  it('is capped at six hours, so a long outage still gets four tries a day', () => {
    expect(SUPPORT_EMAIL_RETRY_MAX_MS).toBe(6 * 60 * MINUTE);
  });
});
