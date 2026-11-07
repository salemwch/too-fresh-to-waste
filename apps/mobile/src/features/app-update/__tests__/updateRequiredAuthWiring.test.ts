/**
 * The auth service's own axios calls (sign-in, Google, refresh, me - every one
 * held to the minimum build) report a 426 APP_UPDATE_REQUIRED to the update
 * screen. Drop its `noteUpdateRequired` call and a refused build at sign-in
 * sees "Please update the app to continue." with no way to do it.
 */
import axios from 'axios';

import { authService } from '@/features/auth/services/authService';

import { isUpdateRequiredByServer } from '../updateRequiredSignal';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;

const httpError = (status: number, code: string) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    code: 'ERR_BAD_REQUEST',
    isAxiosError: true,
    response: { status, data: { code, message: 'Please update the app to continue.' } },
  });

beforeEach(() => {
  // The automock stubs isAxiosError; the real one is what both the auth
  // service and the signal branch on.
  (mockedAxios.isAxiosError as unknown as jest.Mock).mockImplementation(
    (e: unknown) => (e as { isAxiosError?: boolean })?.isAxiosError === true,
  );
});

describe('sign-in and the update screen', () => {
  it('a wrong password (401) does not open it', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      httpError(401, 'INVALID_CREDENTIALS'),
    );
    await expect(authService.login({ email: 'a@b.com', password: 'pw' })).rejects.toBeDefined();
    expect(isUpdateRequiredByServer()).toBe(false);
  });

  it('a 426 APP_UPDATE_REQUIRED opens it', async () => {
    (mockedAxios as unknown as jest.Mock).mockRejectedValueOnce(
      httpError(426, 'APP_UPDATE_REQUIRED'),
    );
    await expect(authService.login({ email: 'a@b.com', password: 'pw' })).rejects.toBeDefined();
    expect(isUpdateRequiredByServer()).toBe(true);
  });
});
