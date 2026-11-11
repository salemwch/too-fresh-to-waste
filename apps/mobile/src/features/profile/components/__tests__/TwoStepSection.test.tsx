/**
 * TwoStepSection - every state of two-step verification on the Security
 * screen, and every code the settings routes refuse with, against the real
 * section, hooks and query client; only the HTTP service, the clipboard and
 * the toast are replaced.
 *
 * The secret (QR, key, otpauth URL) and the backup codes must live only in
 * the section's state: the last describe checks that neither the mutation
 * cache, the query cache nor what persister.ts would write holds them.
 */

import Clipboard from '@react-native-clipboard/clipboard';
import { dehydrate, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import React from 'react';
import { Linking, Share } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { shouldPersistQuery } from '@/lib/react-query/persister';
import { showSuccessToast } from '@/utils/toast';

import { mfaSettingsService } from '../../services/mfaSettingsService';
import { TwoStepSection } from '../TwoStepSection';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('../../services/mfaSettingsService', () => ({
  mfaSettingsService: {
    getStatus: jest.fn(),
    startSetup: jest.fn(),
    confirmSetup: jest.fn(),
    disable: jest.fn(),
    regenerateBackupCodes: jest.fn(),
  },
}));
jest.mock('@react-native-clipboard/clipboard', () => ({ setString: jest.fn() }));
jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn(), showErrorToast: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const service = jest.mocked(mfaSettingsService);
const s = en.profile.twoStep;

const SETUP = Object.freeze({
  qrCode: 'data:image/png;base64,QRPNGDATA',
  otpauthUrl: 'otpauth://totp/Too%20Fresh%20To%20Waste:amel%40example.com?secret=JBSWY3DPEHPK3PXP',
  manualEntryKey: 'JBSWY3DPEHPK3PXP',
});
const BACKUP_CODES = Object.freeze([
  'AAAA1111',
  'BBBB2222',
  'CCCC3333',
  'DDDD4444',
  'EEEE5555',
  'FFFF6666',
  'GGGG7777',
  'HHHH8888',
  'JJJJ9999',
  'KKKK0000',
]);
const OFF = Object.freeze({ isEnabled: false, backupCodesRemaining: 0 });
const ON = Object.freeze({ isEnabled: true, backupCodesRemaining: 7 });

const config = { url: '/auth/mfa', headers: {} } as InternalAxiosRequestConfig;

/** A refusal as apiClient rejects with it. */
function refused(status: number, code?: string): AxiosError {
  const response: AxiosResponse = {
    data: { status, ...(code !== undefined ? { code } : {}), message: 'Server wording' },
    status,
    statusText: '',
    headers: {},
    config,
  };
  return new AxiosError(`status ${status}`, 'ERR_BAD_REQUEST', config, null, response);
}

let client: QueryClient;
let onSignInAgain: jest.Mock;

function renderSection(passwordExpected = true) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  onSignInAgain = jest.fn();
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider defaultTheme='light'>
        <TwoStepSection passwordExpected={passwordExpected} onSignInAgain={onSignInAgain} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/**
 * A paste, as the platform delivers it: the TextInput cuts the raw text at
 * its `maxLength` before `onChangeText` sees it (fireEvent alone skips that).
 */
function paste(testID: string, text: string) {
  const field = screen.getByTestId(testID);
  const maxLength = field.props['maxLength'] as number | undefined;
  fireEvent.changeText(field, maxLength === undefined ? text : text.slice(0, maxLength));
}

const button = (name: string) => screen.getByRole('button', { name });
const isDisabled = (name: string) => button(name).props['accessibilityState']?.disabled === true;

async function openSetup(passwordExpected = true) {
  service.getStatus.mockResolvedValue({ ...OFF });
  service.startSetup.mockResolvedValue({ ...SETUP });
  renderSection(passwordExpected);
  fireEvent.press(await screen.findByText(s.turnOn));
  if (passwordExpected) {
    fireEvent.changeText(screen.getByTestId('two-step-password'), 'Current-Pass-1');
    fireEvent.press(button(s.continue));
  }
  await screen.findByTestId('two-step-key');
}

async function openCodes() {
  await openSetup();
  service.confirmSetup.mockResolvedValue({
    backupCodes: [...BACKUP_CODES],
    otherSessions: 'ended',
  });
  service.getStatus.mockResolvedValue({ isEnabled: true, backupCodesRemaining: 10 });
  fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '123456');
  fireEvent.press(button(s.confirm));
  await screen.findByTestId('two-step-backup-codes');
}

async function openOwner(action: 'turnOff' | 'newCodes') {
  service.getStatus.mockResolvedValue({ ...ON });
  renderSection();
  fireEvent.press(await screen.findByText(s[action]));
  await screen.findByTestId('two-step-owner-code');
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(async () => {
  client.clear();
  await i18n.changeLanguage('en');
});

describe('the status', () => {
  it('holds a skeleton while the status loads', () => {
    service.getStatus.mockReturnValue(new Promise(() => undefined));
    renderSection();

    // Hidden from a screen reader for its first 300 ms (useSkeletonReveal), so asked for as such.
    expect(screen.getByTestId('two-step-loading', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByText(s.turnOn)).toBeNull();
  });

  it('says it could not load, and Retry reads it again', async () => {
    service.getStatus.mockRejectedValueOnce(refused(500));
    renderSection();

    expect(await screen.findByText(s.loadFailed)).toBeTruthy();
    expect(screen.queryByText(s.turnOn)).toBeNull();

    service.getStatus.mockResolvedValueOnce({ ...OFF });
    fireEvent.press(button(en.common.retry));

    expect(await screen.findByText(s.turnOn)).toBeTruthy();
    expect(service.getStatus).toHaveBeenCalledTimes(2);
  });

  it('offline with nothing cached: says it could not load, with Retry, not an endless skeleton', async () => {
    onlineManager.setOnline(false);
    try {
      service.getStatus.mockResolvedValue({ ...OFF });
      renderSection();

      expect(await screen.findByText(s.loadFailed)).toBeTruthy();
      expect(screen.queryByTestId('two-step-loading', { includeHiddenElements: true })).toBeNull();
      expect(service.getStatus).not.toHaveBeenCalled();

      onlineManager.setOnline(true);
      fireEvent.press(button(en.common.retry));
      expect(await screen.findByText(s.turnOn)).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('off: explains two-step and offers to turn it on', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    renderSection();

    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(button(s.turnOn)).toBeTruthy();
    expect(screen.queryByText(s.turnOff)).toBeNull();
  });

  it.each([
    [7, '7 backup codes left'],
    [1, '1 backup code left'],
  ])('on with %i codes: says how many are left, offers new codes and turn off', async (n, text) => {
    service.getStatus.mockResolvedValue({ isEnabled: true, backupCodesRemaining: n });
    renderSection();

    expect(await screen.findByText(s.onStatus)).toBeTruthy();
    expect(screen.getByTestId('two-step-remaining')).toHaveTextContent(text);
    expect(button(s.newCodes)).toBeTruthy();
    expect(button(s.turnOff)).toBeTruthy();
    expect(screen.queryByText(s.turnOn)).toBeNull();
  });

  it('on with no codes left: says so and points at new codes', async () => {
    service.getStatus.mockResolvedValue({ isEnabled: true, backupCodesRemaining: 0 });
    renderSection();

    expect(await screen.findByText(s.noCodesLeft)).toBeTruthy();
    expect(screen.queryByText(/0 backup codes/u)).toBeNull();
  });
});

describe('turning it on, an account with a password', () => {
  it('asks for the password first, and sends it', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    service.startSetup.mockResolvedValue({ ...SETUP });
    renderSection(true);

    fireEvent.press(await screen.findByText(s.turnOn));
    expect(service.startSetup).not.toHaveBeenCalled();
    expect(isDisabled(s.continue)).toBe(true);

    fireEvent.changeText(screen.getByTestId('two-step-password'), 'Current-Pass-1');
    expect(isDisabled(s.continue)).toBe(false);
    fireEvent.press(button(s.continue));

    expect(await screen.findByTestId('two-step-key')).toHaveTextContent(SETUP.manualEntryKey);
    expect(service.startSetup).toHaveBeenCalledWith('Current-Pass-1');
    expect(screen.getByTestId('two-step-qr').props['source']).toEqual({ uri: SETUP.qrCode });
    expect(screen.queryByTestId('two-step-password')).toBeNull();
  });

  it('a wrong password: says so under the field, and the step stays', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    service.startSetup.mockRejectedValue(refused(400, 'CURRENT_PASSWORD_INCORRECT'));
    renderSection(true);

    fireEvent.press(await screen.findByText(s.turnOn));
    fireEvent.changeText(screen.getByTestId('two-step-password'), 'wrong');
    fireEvent.press(button(s.continue));

    expect(await screen.findByText(s.errors.currentPasswordIncorrect)).toBeTruthy();
    expect(screen.getByTestId('two-step-password')).toBeTruthy();
    expect(screen.queryByTestId('two-step-error')).toBeNull();
    expect(screen.queryByText('Server wording')).toBeNull();
  });

  it('already on elsewhere: says so and shows the status again', async () => {
    service.getStatus.mockResolvedValueOnce({ ...OFF }).mockResolvedValue({ ...ON });
    service.startSetup.mockRejectedValue(refused(409, 'MFA_ALREADY_ENABLED'));
    renderSection(true);

    fireEvent.press(await screen.findByText(s.turnOn));
    fireEvent.changeText(screen.getByTestId('two-step-password'), 'Current-Pass-1');
    fireEvent.press(button(s.continue));

    expect(await screen.findByText(s.errors.alreadyEnabled)).toBeTruthy();
    expect(await screen.findByText(s.onStatus)).toBeTruthy();
    expect(screen.queryByTestId('two-step-password')).toBeNull();
  });

  it('any other failure: the generic copy, never the server text', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    service.startSetup.mockRejectedValue(refused(500));
    renderSection(true);

    fireEvent.press(await screen.findByText(s.turnOn));
    fireEvent.changeText(screen.getByTestId('two-step-password'), 'Current-Pass-1');
    fireEvent.press(button(s.continue));

    expect(await screen.findByText(s.errors.generic)).toBeTruthy();
    expect(screen.queryByText('Server wording')).toBeNull();
  });
});

describe('turning it on, a Google, Facebook or Apple account', () => {
  it('starts at once, with no password', async () => {
    await openSetup(false);

    expect(service.startSetup).toHaveBeenCalledWith(undefined);
  });

  it('a linked password (CURRENT_PASSWORD_INCORRECT): asks for it, then sends it', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    service.startSetup
      .mockRejectedValueOnce(refused(400, 'CURRENT_PASSWORD_INCORRECT'))
      .mockResolvedValueOnce({ ...SETUP });
    renderSection(false);

    fireEvent.press(await screen.findByText(s.turnOn));

    expect(await screen.findByText(s.passwordNeeded)).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('two-step-password'), 'Linked-Pass-1');
    fireEvent.press(button(s.continue));

    await screen.findByTestId('two-step-key');
    expect(service.startSetup).toHaveBeenLastCalledWith('Linked-Pass-1');
  });

  it('no recent sign-in: says why and offers to sign in again', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    service.startSetup.mockRejectedValue(refused(403, 'RECENT_SIGN_IN_REQUIRED'));
    renderSection(false);

    fireEvent.press(await screen.findByText(s.turnOn));

    expect(await screen.findByText(s.errors.recentSignInRequired)).toBeTruthy();
    fireEvent.press(button(s.signInAgain));
    expect(onSignInAgain).toHaveBeenCalledTimes(1);
    expect(isDisabled(s.signInAgain)).toBe(true);
  });
});

describe('the setup step', () => {
  it('opens the authenticator app with the otpauth URL', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openSetup();

    fireEvent.press(button(s.openApp));

    expect(open).toHaveBeenCalledWith(SETUP.otpauthUrl);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(s.openAppFailed)).toBeNull();
  });

  it('no app for otpauth: says so, the key stays to type in', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('No Activity found'));
    await openSetup();

    fireEvent.press(button(s.openApp));

    expect(await screen.findByText(s.openAppFailed)).toBeTruthy();
    expect(screen.getByTestId('two-step-key')).toHaveTextContent(SETUP.manualEntryKey);
  });

  it('copies the key', async () => {
    await openSetup();

    fireEvent.press(button(s.copyKey));

    expect(Clipboard.setString).toHaveBeenCalledWith(SETUP.manualEntryKey);
    expect(showSuccessToast).toHaveBeenCalledWith(s.copied);
  });

  it('confirms only six digits', async () => {
    await openSetup();

    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '12345');
    expect(isDisabled(s.confirm)).toBe(true);
    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '123 456');
    expect(isDisabled(s.confirm)).toBe(false);
  });

  it('a code pasted as "123 456" keeps all six digits', async () => {
    await openSetup();
    service.confirmSetup.mockResolvedValue({
      backupCodes: [...BACKUP_CODES],
      otherSessions: 'ended',
    });
    paste('two-step-setup-code', '123 456');
    expect(isDisabled(s.confirm)).toBe(false);
    fireEvent.press(button(s.confirm));
    await screen.findByTestId('two-step-backup-codes');
    expect(service.confirmSetup).toHaveBeenCalledWith('123456');
  });

  it('a code from an Arabic keyboard (Arabic-Indic digits) is sent as ASCII', async () => {
    await openSetup();
    service.confirmSetup.mockResolvedValue({
      backupCodes: [...BACKUP_CODES],
      otherSessions: 'ended',
    });

    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '١٢٣٤٥٦');
    expect(isDisabled(s.confirm)).toBe(false);
    fireEvent.press(button(s.confirm));
    await screen.findByTestId('two-step-backup-codes');
    expect(service.confirmSetup).toHaveBeenCalledWith('123456');
  });

  it('a wrong code: says so under the field, empties it, the step stays', async () => {
    await openSetup();
    service.confirmSetup.mockRejectedValue(refused(400, 'VERIFICATION_CODE_INVALID'));

    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '000000');
    fireEvent.press(button(s.confirm));

    expect(await screen.findByText(s.errors.codeInvalid)).toBeTruthy();
    expect(screen.getByTestId('two-step-setup-code').props['value']).toBe('');
    expect(screen.queryByTestId('two-step-error')).toBeNull();
    expect(screen.getByTestId('two-step-key')).toBeTruthy();
  });

  it('expired (MFA_SETUP_NOT_FOUND): says so, and Start again begins anew', async () => {
    await openSetup();
    service.confirmSetup.mockRejectedValue(refused(400, 'MFA_SETUP_NOT_FOUND'));

    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '123456');
    fireEvent.press(button(s.confirm));
    expect(await screen.findByText(s.errors.setupExpired)).toBeTruthy();

    fireEvent.press(button(s.startAgain));

    expect(screen.queryByTestId('two-step-key')).toBeNull();
    expect(screen.queryByText(SETUP.manualEntryKey)).toBeNull();
    expect(screen.getByTestId('two-step-password').props['value']).toBe('');
  });

  it('Cancel drops the secret from the screen', async () => {
    await openSetup();

    fireEvent.press(button(en.common.cancel));

    expect(screen.queryByText(SETUP.manualEntryKey)).toBeNull();
    expect(screen.queryByTestId('two-step-qr')).toBeNull();
    expect(await screen.findByText(s.turnOn)).toBeTruthy();
  });
});

describe('the backup codes', () => {
  it('shows them once with copy and share, after confirming the first code', async () => {
    await openCodes();

    expect(service.confirmSetup).toHaveBeenCalledWith('123456');
    for (const code of BACKUP_CODES) expect(screen.getByText(code)).toBeTruthy();
    expect(screen.queryByTestId('two-step-key')).toBeNull();
    // The status was read again: two-step is on now.
    await waitFor(() => expect(service.getStatus).toHaveBeenCalledTimes(2));
  });

  it('Copy all and Share carry every code, one per line', async () => {
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await openCodes();

    fireEvent.press(button(s.copyAll));
    fireEvent.press(button(s.share));

    expect(Clipboard.setString).toHaveBeenCalledWith(BACKUP_CODES.join('\n'));
    expect(share).toHaveBeenCalledWith({ title: s.shareTitle, message: BACKUP_CODES.join('\n') });
  });

  it('a dismissed or failed share leaves the codes on screen', async () => {
    jest.spyOn(Share, 'share').mockRejectedValue(new Error('dismissed'));
    await openCodes();

    fireEvent.press(button(s.share));

    await waitFor(() => expect(Share.share).toHaveBeenCalled());
    expect(screen.getByText(BACKUP_CODES[0] as string)).toBeTruthy();
  });

  it('"I saved them" closes them for good and shows the status', async () => {
    await openCodes();

    fireEvent.press(button(s.saved));

    expect(screen.queryByText(BACKUP_CODES[0] as string)).toBeNull();
    expect(await screen.findByText('10 backup codes left')).toBeTruthy();
  });
});

describe('turning it off and new codes', () => {
  it('turns off with a code, says so, and shows it off', async () => {
    await openOwner('turnOff');
    service.disable.mockResolvedValue({ ...OFF, otherSessions: 'ended' });
    // Shown from the answer itself: no second read is needed.
    service.getStatus.mockReturnValue(new Promise(() => undefined));

    expect(isDisabled(s.turnOff)).toBe(true);
    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '654321');
    fireEvent.press(button(s.turnOff));

    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(service.disable).toHaveBeenCalledWith('654321');
    expect(showSuccessToast).toHaveBeenCalledWith(s.turnedOff);
  });

  it('turns off with a code pasted as "654-321" in Arabic-Indic digits', async () => {
    await openOwner('turnOff');
    service.disable.mockResolvedValue({ ...OFF, otherSessions: 'ended' });
    paste('two-step-owner-code', '٦٥٤-٣٢١');
    fireEvent.press(button(s.turnOff));

    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(service.disable).toHaveBeenCalledWith('654321');
  });

  it('a backup code pasted as "ab3d-ef7h" keeps all eight characters', async () => {
    await openOwner('newCodes');
    service.regenerateBackupCodes.mockResolvedValue({ backupCodes: [...BACKUP_CODES] });
    paste('two-step-owner-code', 'ab3d-ef7h');
    fireEvent.press(button(s.newCodes));

    expect(await screen.findByTestId('two-step-backup-codes')).toBeTruthy();
    expect(service.regenerateBackupCodes).toHaveBeenCalledWith('AB3DEF7H');
  });

  it('makes new codes with a backup code, read as the server reads it', async () => {
    await openOwner('newCodes');
    service.regenerateBackupCodes.mockResolvedValue({ backupCodes: [...BACKUP_CODES] });

    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), 'ab3d ef7h');
    fireEvent.press(button(s.newCodes));

    expect(await screen.findByTestId('two-step-backup-codes')).toBeTruthy();
    expect(service.regenerateBackupCodes).toHaveBeenCalledWith('AB3DEF7H');
  });

  it('a wrong code: says so under the field, and the step stays', async () => {
    await openOwner('turnOff');
    service.disable.mockRejectedValue(refused(400, 'VERIFICATION_CODE_INVALID'));

    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '000000');
    fireEvent.press(button(s.turnOff));

    expect(await screen.findByText(s.errors.codeInvalid)).toBeTruthy();
    expect(screen.getByTestId('two-step-owner-code').props['value']).toBe('');
    expect(screen.queryByTestId('two-step-error')).toBeNull();
  });

  it('locked (MFA_TEMPORARILY_LOCKED): says to wait 15 minutes', async () => {
    await openOwner('newCodes');
    service.regenerateBackupCodes.mockRejectedValue(refused(429, 'MFA_TEMPORARILY_LOCKED'));

    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '123456');
    fireEvent.press(button(s.newCodes));

    expect(await screen.findByText(s.errors.locked)).toBeTruthy();
    expect(screen.getByTestId('two-step-owner-code')).toBeTruthy();
  });

  it('already off elsewhere (MFA_NOT_ENABLED): says so and shows it off', async () => {
    await openOwner('turnOff');
    service.disable.mockRejectedValue(refused(400, 'MFA_NOT_ENABLED'));
    service.getStatus.mockResolvedValue({ ...OFF });

    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '123456');
    fireEvent.press(button(s.turnOff));

    expect(await screen.findByText(s.errors.notEnabled)).toBeTruthy();
    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(screen.queryByTestId('two-step-owner-code')).toBeNull();
  });
});

describe('the secret lives only in the section', () => {
  const secrets = [SETUP.qrCode, SETUP.otpauthUrl, SETUP.manualEntryKey, ...BACKUP_CODES];

  /** Everything the query client holds, as text: both caches, data and variables. */
  const clientText = () =>
    JSON.stringify({
      queries: client
        .getQueryCache()
        .getAll()
        .map(q => ({ key: q.queryKey, state: q.state })),
      mutations: client
        .getMutationCache()
        .getAll()
        .map(m => m.state),
    });

  it('while on screen, the query client holds no secret, password or code', async () => {
    await openSetup();
    for (const secret of [...secrets, 'Current-Pass-1']) expect(clientText()).not.toContain(secret);

    service.confirmSetup.mockResolvedValue({
      backupCodes: [...BACKUP_CODES],
      otherSessions: 'ended',
    });
    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '123456');
    fireEvent.press(button(s.confirm));
    await screen.findByTestId('two-step-backup-codes');

    for (const secret of secrets) expect(clientText()).not.toContain(secret);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  });

  it('nothing of it would be written to disk', async () => {
    await openCodes();

    const persisted = JSON.stringify(
      dehydrate(client, { shouldDehydrateQuery: shouldPersistQuery }),
    );
    for (const secret of secrets) expect(persisted).not.toContain(secret);
    expect(persisted).not.toContain('mfa');
  });

  it('offline, a request fails at once instead of pausing (a paused one is written to disk)', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    service.startSetup.mockRejectedValue(new Error('Network Error'));
    renderSection(true);
    await screen.findByText(s.turnOn);
    onlineManager.setOnline(false);
    try {
      fireEvent.press(button(s.turnOn));
      fireEvent.changeText(screen.getByTestId('two-step-password'), 'Current-Pass-1');
      fireEvent.press(button(s.continue));

      expect(await screen.findByText(s.errors.generic)).toBeTruthy();
      expect(service.startSetup).toHaveBeenCalledWith('Current-Pass-1');
      expect(JSON.stringify(dehydrate(client))).not.toContain('Current-Pass-1');
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('unmounting mid-request keeps nothing once the answer lands', async () => {
    jest.useFakeTimers();
    try {
      service.getStatus.mockResolvedValue({ ...OFF });
      let answer: (value: typeof SETUP) => void = () => undefined;
      service.startSetup.mockReturnValue(
        new Promise(resolve => {
          answer = resolve;
        }),
      );
      const view = renderSection(false);
      fireEvent.press(await screen.findByText(s.turnOn));

      view.unmount();
      // A few milliseconds, not the five minutes a default gcTime would wait.
      await act(async () => {
        answer({ ...SETUP });
        await Promise.resolve();
        jest.advanceTimersByTime(10);
      });
      await act(async () => {
        jest.advanceTimersByTime(10);
      });

      expect(client.getMutationCache().getAll()).toHaveLength(0);
      for (const secret of secrets) expect(clientText()).not.toContain(secret);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe.each([
  ['fr', fr],
  ['ar', ar],
] as const)('in %s', (locale, bundle) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('off and on render their own copy, with no placeholder left', async () => {
    service.getStatus.mockResolvedValue({ ...OFF });
    const view = renderSection();
    expect(await screen.findByText(bundle.profile.twoStep.offDescription)).toBeTruthy();
    view.unmount();

    service.getStatus.mockResolvedValue({ isEnabled: true, backupCodesRemaining: 3 });
    renderSection();
    expect(await screen.findByText(bundle.profile.twoStep.onStatus)).toBeTruthy();
    expect(screen.getByTestId('two-step-remaining')).toHaveTextContent(/3/u);
    expect(screen.queryAllByText(/\{\{/u)).toHaveLength(0);
  });
});

describe('other devices signed out', () => {
  it('turning it on says so with the backup codes', async () => {
    await openCodes();

    expect(screen.getByTestId('two-step-signed-out')).toHaveTextContent(s.otherDevicesSignedOut);
  });

  it('turning it off says so on the status, until the next action', async () => {
    await openOwner('turnOff');
    service.disable.mockResolvedValue({ ...OFF, otherSessions: 'ended' });
    service.getStatus.mockResolvedValue({ ...OFF });
    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '654321');
    fireEvent.press(button(s.turnOff));

    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(screen.getByTestId('two-step-signed-out')).toHaveTextContent(s.otherDevicesSignedOut);

    service.startSetup.mockReturnValue(new Promise(() => undefined));
    fireEvent.press(button(s.turnOn));
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
  });

  it('new backup codes sign nothing out, so they do not say it', async () => {
    await openOwner('newCodes');
    service.regenerateBackupCodes.mockResolvedValue({ backupCodes: [...BACKUP_CODES] });
    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '654321');
    fireEvent.press(button(s.newCodes));

    expect(await screen.findByTestId('two-step-backup-codes')).toBeTruthy();
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
    fireEvent.press(button(s.saved));
    expect(await screen.findByTestId('two-step-remaining')).toBeTruthy();
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
  });

  it('a refused turn off does not say it', async () => {
    await openOwner('turnOff');
    service.disable.mockRejectedValue(refused(400, 'MFA_NOT_ENABLED'));
    service.getStatus.mockResolvedValue({ ...OFF });
    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '654321');
    fireEvent.press(button(s.turnOff));

    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
  });

  it.each([
    ['fr', fr],
    ['ar', ar],
  ] as const)('turning it off in %s says it in that language', async (locale, bundle) => {
    await i18n.changeLanguage(locale);
    const copy = bundle.profile.twoStep;
    service.getStatus.mockResolvedValue({ ...ON });
    service.disable.mockResolvedValue({ ...OFF, otherSessions: 'ended' });
    renderSection();
    fireEvent.press(await screen.findByText(copy.turnOff));
    await screen.findByTestId('two-step-owner-code');
    service.getStatus.mockResolvedValue({ ...OFF });
    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '654321');
    fireEvent.press(button(copy.turnOff));

    expect(await screen.findByText(copy.offDescription)).toBeTruthy();
    expect(screen.getByTestId('two-step-signed-out')).toHaveTextContent(copy.otherDevicesSignedOut);
    expect(copy.otherDevicesSignedOut).not.toBe(s.otherDevicesSignedOut);
  });

  type OtherSessions = 'ended' | 'all-ended' | 'unchanged';

  /** Turns it on from the setup step with the given answer. */
  async function turnOnWith(otherSessions: OtherSessions) {
    await openSetup();
    service.confirmSetup.mockResolvedValue({ backupCodes: [...BACKUP_CODES], otherSessions });
    service.getStatus.mockResolvedValue({ isEnabled: true, backupCodesRemaining: 10 });
    fireEvent.changeText(screen.getByTestId('two-step-setup-code'), '123456');
    fireEvent.press(button(s.confirm));
    await screen.findByTestId('two-step-backup-codes');
  }

  /** Turns it off from the status with the given answer. */
  async function turnOffWith(otherSessions: OtherSessions) {
    await openOwner('turnOff');
    service.disable.mockResolvedValue({ ...OFF, otherSessions });
    service.getStatus.mockResolvedValue({ ...OFF });
    fireEvent.changeText(screen.getByTestId('two-step-owner-code'), '654321');
    fireEvent.press(button(s.turnOff));
    expect(await screen.findByText(s.offDescription)).toBeTruthy();
  }

  it('turning it on with no other session signed out does not say it', async () => {
    await turnOnWith('unchanged');

    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
    expect(screen.queryByTestId('two-step-signed-out-everywhere')).toBeNull();
  });

  it('turning it off with no other session signed out does not say it', async () => {
    await turnOffWith('unchanged');

    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
    expect(screen.queryByTestId('two-step-signed-out-everywhere')).toBeNull();
    expect(showSuccessToast).toHaveBeenCalledWith(s.turnedOff);
  });

  it('turning it on when this device was signed out too: says so with the codes, and "I saved them" signs in again', async () => {
    await turnOnWith('all-ended');

    expect(screen.getByTestId('two-step-signed-out-everywhere')).toHaveTextContent(
      s.signedOutEverywhere,
    );
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
    // Nothing is read with a dead session while the codes are on screen.
    expect(service.getStatus).toHaveBeenCalledTimes(1);
    expect(onSignInAgain).not.toHaveBeenCalled();
    fireEvent.press(button(s.saved));
    expect(onSignInAgain).toHaveBeenCalledTimes(1);
  });

  it('turning it off when this device was signed out too: says so, and offers to sign in again', async () => {
    await turnOffWith('all-ended');

    expect(screen.getByTestId('two-step-signed-out-everywhere')).toHaveTextContent(
      s.signedOutEverywhere,
      { exact: false },
    );
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
    fireEvent.press(button(s.signInAgain));
    expect(onSignInAgain).toHaveBeenCalledTimes(1);
  });

  it('the line goes when the status changes underneath (turned on elsewhere), and does not come back', async () => {
    await turnOffWith('ended');
    expect(screen.getByTestId('two-step-signed-out')).toBeTruthy();

    service.getStatus.mockResolvedValue({ ...ON });
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(await screen.findByTestId('two-step-remaining')).toBeTruthy();

    service.getStatus.mockResolvedValue({ ...OFF });
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(await screen.findByText(s.offDescription)).toBeTruthy();
    expect(screen.queryByTestId('two-step-signed-out')).toBeNull();
  });

  it('signed out everywhere is written in French and Arabic', () => {
    expect(fr.profile.twoStep.signedOutEverywhere).not.toBe(s.signedOutEverywhere);
    expect(ar.profile.twoStep.signedOutEverywhere).not.toBe(s.signedOutEverywhere);
  });
});
