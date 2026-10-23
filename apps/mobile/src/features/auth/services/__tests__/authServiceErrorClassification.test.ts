import axios from 'axios';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { ErrorType, getErrorMessage } from '@/utils/errorHandler';

import { classifyRefreshFailure } from '../../store/thunks/refreshFailure';
import { authService } from '../authService';

/**
 * Covers the seam where an axios failure becomes an `AppError`.
 *
 * The bug this exists for: `handleRequestError` sent *every* axios error to
 * `handleHttpError`, which branches on `error.response.status`. A timeout has
 * no response, so no branch matched and it fell through to
 * `NETWORK / 'Network request failed'` - and the sign-in thunk, matching on the
 * word "network", told the user to check their internet while the server was
 * merely cold-starting (~54s against a 15s client timeout).
 *
 * Nothing failed when that was wrong, which is why these run: each case asserts
 * the `errorCode` the thunks actually branch on, not just that something threw.
 */

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

/** An axios rejection with no `response` - the shape a timeout really has. */
function axiosErrorWithoutResponse(code: string, message: string) {
  return Object.assign(new Error(message), { code, isAxiosError: true, response: undefined });
}

function axiosErrorWithResponse(status: number, data: unknown) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    code: 'ERR_BAD_REQUEST',
    isAxiosError: true,
    response: { status, data },
  });
}

async function loginAndCaptureError(): Promise<Record<string, unknown>> {
  try {
    await authService.login({ email: 'a@b.com', password: 'pw' });
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('login resolved, but the test needs it to reject');
}

beforeEach(() => {
  jest.clearAllMocks();
  // `isAxiosError` is a real function on the module; the automock stubs it, so
  // restore the behaviour every branch under test depends on.
  (mockedAxios.isAxiosError as unknown as jest.Mock).mockImplementation(
    (e: unknown) => (e as { isAxiosError?: boolean })?.isAxiosError === true,
  );
});

describe('errors with no HTTP response', () => {
  it('classifies an aborted request as TIMEOUT, not a connectivity failure', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse('ECONNABORTED', 'timeout of 15000ms exceeded'),
    );

    const error = await loginAndCaptureError();

    expect(error['type']).toBe(ErrorType.NETWORK);
    // The whole point. OFFLINE here is the regression.
    expect(error['errorCode']).toBe('TIMEOUT');
  });

  it('classifies ETIMEDOUT as TIMEOUT', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse('ETIMEDOUT', 'connect ETIMEDOUT'),
    );

    expect((await loginAndCaptureError())['errorCode']).toBe('TIMEOUT');
  });

  it('classifies a failed connection as OFFLINE', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse('ERR_NETWORK', 'Network Error'),
    );

    const error = await loginAndCaptureError();

    expect(error['type']).toBe(ErrorType.NETWORK);
    expect(error['errorCode']).toBe('OFFLINE');
  });

  it('keeps TIMEOUT and OFFLINE distinct', async () => {
    // Asserted as a pair because the failure mode is collapsing them, which a
    // pair of independent single-value assertions would not notice.
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse('ECONNABORTED', 'timeout of 15000ms exceeded'),
    );
    const timedOut = await loginAndCaptureError();

    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse('ERR_NETWORK', 'Network Error'),
    );
    const offline = await loginAndCaptureError();

    expect(timedOut['errorCode']).not.toBe(offline['errorCode']);
  });
});

/*
 * A connection that never reached the server. On a phone axios reports most of
 * these as ERR_NETWORK; these are the codes it uses when it can name the cause,
 * and they are the same failure. They reached UNKNOWN, and once its message
 * became translated copy, classifyRefreshFailure (which matched "econnrefused"
 * in the old English text) no longer saw a network error and ended the session.
 */
const UNREACHED = ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'] as const;

describe('a request that never reached the server', () => {
  it.each(UNREACHED)('classifies %s as OFFLINE', async code => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse(code, `connect ${code} 10.0.2.2:3000`),
    );

    const error = await loginAndCaptureError();

    expect(error['type']).toBe(ErrorType.NETWORK);
    expect(error['errorCode']).toBe('OFFLINE');
  });

  it('leaves a cancelled request UNKNOWN: it is not a connectivity failure', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithoutResponse('ERR_CANCELED', 'canceled'),
    );

    expect((await loginAndCaptureError())['type']).toBe(ErrorType.UNKNOWN);
  });
});

describe('a token refresh keeps the session when the server was not reached', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  async function refreshFailure(rejection: unknown) {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(rejection);
    try {
      await authService.refreshToken({ refreshToken: 'r' });
    } catch (error) {
      return classifyRefreshFailure(error);
    }
    throw new Error('refresh resolved, but the test needs it to reject');
  }

  // In French, so no English word in a message can carry the classification.
  it.each(['ERR_NETWORK', 'ECONNABORTED', ...UNREACHED])('%s', async code => {
    await i18n.changeLanguage('fr');

    const failure = await refreshFailure(axiosErrorWithoutResponse(code, `connect ${code}`));

    expect(failure.isNetworkError).toBe(true);
    expect(failure.isTokenRejected).toBe(false);
  });

  it('a 401 from the server is not a network error', async () => {
    const failure = await refreshFailure(
      axiosErrorWithResponse(401, { message: 'Invalid refresh token', code: 'INVALID_TOKEN' }),
    );

    expect(failure.isNetworkError).toBe(false);
  });
});

describe('errors that do carry an HTTP response still reach the HTTP handler', () => {
  it('keeps the backend message on a 401', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithResponse(401, { message: 'Invalid email or password' }),
    );

    const error = await loginAndCaptureError();

    // Proves the response-less short-circuit did not swallow real HTTP errors:
    // the backend's own wording survives, and it is not labelled NETWORK.
    expect(error['message']).toBe('Invalid email or password');
    expect(error['type']).not.toBe(ErrorType.NETWORK);
  });

  it('classifies a 500 as a server error, not a connectivity failure', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithResponse(500, { message: 'Internal server error' }),
    );

    const error = await loginAndCaptureError();

    expect(error['type']).toBe(ErrorType.SERVER_ERROR);
  });

  it('preserves field-level validation errors on a 400', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithResponse(400, {
        message: [{ property: 'email', constraints: { isEmail: 'email must be an email' } }],
      }),
    );

    const error = await loginAndCaptureError();

    // 400 is CLIENT_ERROR, not VALIDATION - that is reserved for 422 below.
    // What matters either way is that the per-field detail survives, because
    // LoginScreen reads it to mark the offending input rather than showing a
    // banner.
    expect(error['type']).toBe(ErrorType.CLIENT_ERROR);
    expect(error['validationErrors']).toEqual({ email: 'email must be an email' });
  });

  it('classifies a 422 as VALIDATION', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      axiosErrorWithResponse(422, { message: 'Validation failed' }),
    );

    expect((await loginAndCaptureError())['type']).toBe(ErrorType.VALIDATION);
  });
});

/**
 * What the person reads. LoginScreen's resend, VerifyPhone and ResetPassword
 * show this message as is (getErrorMessage), so a failure with no backend
 * message must come out in the app's language, never as axios's English
 * ("timeout of 15000ms exceeded", "Network Error").
 */
describe('the message shown for a failure, in each language', () => {
  const LOCALES = { en, fr, ar } as const;

  const FAILURES: ReadonlyArray<[string, () => unknown, (m: typeof en) => string]> = [
    [
      'a timeout',
      () => axiosErrorWithoutResponse('ECONNABORTED', 'timeout of 15000ms exceeded'),
      m => m.auth.errorServerSlow,
    ],
    [
      'no connection',
      () => axiosErrorWithoutResponse('ERR_NETWORK', 'Network Error'),
      m => m.auth.errorNoConnection,
    ],
    [
      'an unexpected failure',
      () => new TypeError('Cannot read properties of undefined'),
      m => m.errors.generic,
    ],
    ['a 502 with no body', () => axiosErrorWithResponse(502, ''), m => m.errors.serverError],
    ['a 400 with no message', () => axiosErrorWithResponse(400, {}), m => m.errors.generic],
  ];

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  describe.each(Object.entries(LOCALES))('in %s', (locale, messages) => {
    it.each(FAILURES)('%s', async (_case, failure, expected) => {
      await i18n.changeLanguage(locale);
      (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(failure());

      let caught: unknown;
      try {
        await authService.resendVerificationEmail('a@b.com');
      } catch (error) {
        caught = error;
      }

      // What LoginScreen renders: the fallback is only for an error with no message.
      expect(getErrorMessage(caught, 'FALLBACK')).toBe(expected(messages));
    });
  });

  it('the copy differs by language, so the cases above are not vacuous', () => {
    for (const [, , expected] of FAILURES) {
      expect(new Set(Object.values(LOCALES).map(expected)).size).toBe(3);
    }
  });
});
