/**
 * The auth service's own axios calls (Google sign-in, sign-up) report a
 * kill-switch refusal, so Login and Register stop offering Google or the
 * sign-up form. Drop its `noteFeatureSwitchRefusal` call and the button the
 * API just refused stays on screen.
 */
import axios from 'axios';

import { authService } from '@/features/auth/services/authService';

import { subscribeFeatureSwitchRefusal } from '../featureSwitchRefusal';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

const httpError = (status: number, code: string) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    code: 'ERR_BAD_REQUEST',
    isAxiosError: true,
    response: { status, data: { code, message: 'Not available right now.' } },
  });

describe('sign-in, sign-up and the server switches', () => {
  const heard = jest.fn();
  let unsubscribe: () => void = () => undefined;

  beforeEach(() => {
    heard.mockClear();
    unsubscribe = subscribeFeatureSwitchRefusal(heard);
    // The automock stubs isAxiosError; the real one is what both the auth
    // service and the signal branch on.
    (mockedAxios.isAxiosError as unknown as jest.Mock).mockImplementation(
      (e: unknown) => (e as { isAxiosError?: boolean })?.isAxiosError === true,
    );
  });
  afterEach(() => unsubscribe());

  it.each(['GOOGLE_SIGN_IN_UNAVAILABLE', 'GOOGLE_SIGNUP_UNAVAILABLE', 'SIGNUPS_PAUSED'])(
    'Google sign-in refused with %s is reported',
    async code => {
      (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(httpError(403, code));

      await expect(authService.googleSignIn('google-id-token')).rejects.toBeDefined();

      expect(heard).toHaveBeenCalledTimes(1);
    },
  );

  it('a sign-up refused with SIGNUPS_PAUSED is reported', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(httpError(403, 'SIGNUPS_PAUSED'));

    await expect(
      authService.register({ email: 'a@b.com', password: 'Abcdefghij1!', firstName: 'A' } as never),
    ).rejects.toBeDefined();

    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('a suspended account (403 ACCOUNT_SUSPENDED) is not', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      httpError(403, 'ACCOUNT_SUSPENDED'),
    );

    await expect(authService.googleSignIn('google-id-token')).rejects.toBeDefined();

    expect(heard).not.toHaveBeenCalled();
  });
});
