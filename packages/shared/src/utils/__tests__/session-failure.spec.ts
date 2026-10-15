import { classifySessionFailure } from '../session-failure';

describe('classifySessionFailure', () => {
  it.each([
    [401, undefined],
    [401, 'SESSION_EXPIRED'],
    [400, 'SESSION_EXPIRED'],
    [400, 'REFRESH_TOKEN_MISSING'],
  ])('%i %s: the session is over', (status, code) => {
    expect(classifySessionFailure(status, code)).toBe('session-over');
  });

  it.each([
    [403, 'ACCOUNT_INACTIVE'],
    [403, 'ACCOUNT_SUSPENDED'],
  ])('%i %s: the account was disabled', (status, code) => {
    expect(classifySessionFailure(status, code)).toBe('suspended');
  });

  // None of these says anything about the session, so none may end it.
  it.each([
    [undefined, undefined], // no response: server down, network gone
    [500, undefined],
    [502, undefined],
    [503, 'SERVICE_UNAVAILABLE'],
    [429, 'RATE_LIMITED'],
    [400, 'VALIDATION_FAILED'],
    [400, undefined],
    [403, 'FORBIDDEN'],
    [403, undefined],
    [404, undefined],
  ])('%p %p: transient, the session is untouched', (status, code) => {
    expect(classifySessionFailure(status, code)).toBe('transient');
  });
});
