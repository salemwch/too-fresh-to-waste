/**
 * The two-step routes the Security screen calls: method, path and body as the
 * API documents them, and the answer handed back unwrapped from the envelope
 * by the real `unwrapBackendResponse`. Only the HTTP calls are replaced.
 * Every consumer test mocks this module, so a wrong path or a returned
 * envelope would otherwise pass every suite and fail on a phone.
 */

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<typeof import('@/services/apiClient')>('@/services/apiClient'),
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

import { mfaSettingsService } from '../mfaSettingsService';

/** The API's envelope, as axios hands it over. */
const envelope = <T>(data: T) => ({ data: { status: 200, message: 'OK', data } });

const STATUS = { isEnabled: true, backupCodesRemaining: 7 };
const SETUP = {
  qrCode: 'data:image/png;base64,QR',
  otpauthUrl: 'otpauth://totp/x',
  manualEntryKey: 'JBSWY3DPEHPK3PXP',
};
const CODES = { backupCodes: ['K7Q2M9XA', 'P4D8W1ZC'] };

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

it('status: GET /auth/mfa/status, unwrapped', async () => {
  mockGet.mockResolvedValue(envelope(STATUS));
  await expect(mfaSettingsService.getStatus()).resolves.toEqual(STATUS);
  expect(mockGet).toHaveBeenCalledWith('/auth/mfa/status');
  expect(mockPost).not.toHaveBeenCalled();
});

it.each([
  [
    'setup with a password',
    () => mfaSettingsService.startSetup('Current#Pass1'),
    '/auth/mfa/setup',
    { currentPassword: 'Current#Pass1' },
    SETUP,
  ],
  ['setup with none', () => mfaSettingsService.startSetup(undefined), '/auth/mfa/setup', {}, SETUP],
  [
    'verify-setup',
    () => mfaSettingsService.confirmSetup('123456'),
    '/auth/mfa/verify-setup',
    { code: '123456' },
    CODES,
  ],
  [
    'disable',
    () => mfaSettingsService.disable('K7Q2M9XA'),
    '/auth/mfa/disable',
    { code: 'K7Q2M9XA' },
    { isEnabled: false, backupCodesRemaining: 0 },
  ],
  [
    'regenerate',
    () => mfaSettingsService.regenerateBackupCodes('654321'),
    '/auth/mfa/backup-codes/regenerate',
    { code: '654321' },
    CODES,
  ],
])('%s: POST %s with exactly that body, unwrapped', async (_name, call, path, body, data) => {
  mockPost.mockResolvedValue(envelope(data));
  await expect(call()).resolves.toEqual(data);
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockPost).toHaveBeenCalledWith(path, body);
  expect(mockGet).not.toHaveBeenCalled();
});

it('a response with no envelope is refused, not handed on as the status', async () => {
  mockGet.mockResolvedValue({ data: STATUS });
  await expect(mfaSettingsService.getStatus()).rejects.toThrow('Invalid response');
});

it('a refusal reaches the caller untouched, so its code can be read', async () => {
  const refusal = { response: { status: 400, data: { code: 'VERIFICATION_CODE_INVALID' } } };
  mockPost.mockRejectedValue(refusal);
  await expect(mfaSettingsService.disable('111111')).rejects.toBe(refusal);
});
