import { serverMessage, serverReference } from '../server-message';

/**
 * What a failed request says about itself: the server's reason and the
 * reference it logged the failure under, read from an Axios-shaped error.
 */

/** An Axios-shaped failure whose answer had `data` as its body. */
const failure = (data: unknown) => ({ response: { status: 403, data } });

const REFUSAL = {
  status: 403,
  code: 'SHOP_PAUSED',
  message: 'Your shop is paused. Resume taking orders to put an offer on sale.',
  errorId: 'ERR-1764684000000-ABCD1234',
};

describe('serverMessage / serverReference', () => {
  it("reads the server's reason and reference from its answer", () => {
    expect(serverMessage(failure(REFUSAL))).toBe(REFUSAL.message);
    expect(serverReference(failure(REFUSAL))).toBe(REFUSAL.errorId);
  });

  it.each([
    ['no answer came (offline, a timeout)', new Error('Network Error')],
    ['a proxy error page instead of JSON', failure('<html>502 Bad Gateway</html>')],
    ['an empty body', failure(undefined)],
    ['not an error at all', null],
  ])('both are null when %s', (_case, error) => {
    expect(serverMessage(error)).toBeNull();
    expect(serverReference(error)).toBeNull();
  });

  it('a body without a reference still gives its reason', () => {
    const { errorId: _omitted, ...withoutReference } = REFUSAL;

    expect(serverMessage(failure(withoutReference))).toBe(REFUSAL.message);
    expect(serverReference(failure(withoutReference))).toBeNull();
  });

  it('a reference that is not text is ignored', () => {
    expect(serverReference(failure({ ...REFUSAL, errorId: 42 }))).toBeNull();
  });
});
