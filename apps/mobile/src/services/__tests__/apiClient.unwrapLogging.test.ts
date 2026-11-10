/**
 * A reply that breaks the envelope is logged by its shape only. A body with no
 * `data` can still carry a token or a two-step secret at the top level (the
 * setup reply holds the authenticator key), and the logger sends to Sentry:
 * the field names say what went wrong without the values.
 */

import { unwrapBackendResponse } from '../apiClient';

jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { Logger: log, NetworkLogger: { logRequest: jest.fn(), logResponse: jest.fn() } };
});

const { Logger } = jest.requireMock('@/utils/logger') as { Logger: { error: jest.Mock } };

const SECRET = 'example-authenticator-key';

describe('unwrapBackendResponse with no data field', () => {
  beforeEach(() => Logger.error.mockClear());

  it('throws and logs the field names, never their values', () => {
    const malformed = { status: 200, message: 'ok', manualEntryKey: SECRET };

    expect(() => unwrapBackendResponse({ data: malformed } as never, 'two-step setup')).toThrow(
      'Invalid response: missing data field for two-step setup',
    );

    expect(Logger.error).toHaveBeenCalledTimes(1);
    const [, details] = Logger.error.mock.calls[0] as [string, unknown];
    expect(details).toEqual({
      context: 'two-step setup',
      fields: ['status', 'message', 'manualEntryKey'],
    });
    expect(JSON.stringify(Logger.error.mock.calls)).not.toContain(SECRET);
  });
});
