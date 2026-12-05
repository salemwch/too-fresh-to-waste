/**
 * Two-step verification in the security settings: every state (loading,
 * failed, off, on, no backup codes left), turning it on (password, QR, key,
 * code, backup codes shown once), new backup codes, turning it off, and every
 * code the routes refuse with, each where the user can act on it.
 */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { MFA_SETTINGS_ERROR_CODES, type MfaSettingsErrorCode } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { MFA_ERROR_COPY } from '../two-step-errors';
import { TwoStepSection } from '../two-step-section';

const mockGetMfaStatus = jest.fn();
const mockGetProfile = jest.fn();
const mockStartMfaSetup = jest.fn();
const mockConfirmMfaSetup = jest.fn();
const mockDisableMfa = jest.fn();
const mockRegenerateBackupCodes = jest.fn();
const mockLogout = jest.fn();

jest.mock('@/services/settings.service', () => ({
  settingsService: {
    getMfaStatus: () => mockGetMfaStatus(),
    getProfile: () => mockGetProfile(),
    startMfaSetup: (payload: unknown) => mockStartMfaSetup(payload),
    confirmMfaSetup: (payload: unknown) => mockConfirmMfaSetup(payload),
    disableMfa: (payload: unknown) => mockDisableMfa(payload),
    regenerateBackupCodes: (payload: unknown) => mockRegenerateBackupCodes(payload),
  },
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ logout: mockLogout }) }));
// The forms are a chunk of their own (next/dynamic), resolved here as the app router does.
jest.mock('next/dynamic', () => jest.requireActual('next/dist/shared/lib/app-dynamic'));

const tt = en.dashboard.twoStep;
const envelope = <T,>(data: T) => ({ data: { data } });
const refusal = (status: number, code: string) => ({
  response: { status, data: { code, message: 'Server words.' } },
});
const OFF = envelope({ isEnabled: false, backupCodesRemaining: 0 });
const ON = envelope({ isEnabled: true, backupCodesRemaining: 7 });
const SETUP = envelope({
  qrCode: 'data:image/png;base64,QR',
  otpauthUrl: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
  manualEntryKey: 'JBSWY3DPEHPK3PXP',
});
const CODES = ['K7Q2M9XA', 'P4D8W1ZC', 'A1B2C3D4', 'E5F6G7H8', 'J9K8L7M6'];
/** What turning it on or off answers: the codes or the status, and what happened to the other sessions. */
type OtherSessions = 'ended' | 'all-ended' | 'unchanged';
const enabled = (otherSessions: OtherSessions) => envelope({ backupCodes: CODES, otherSessions });
const disabled = (otherSessions: OtherSessions) =>
  envelope({ isEnabled: false, backupCodesRemaining: 0, otherSessions });
const ENABLED = enabled('ended');
const DISABLED = disabled('ended');

let client: QueryClient;
const writeText = jest.fn();

function renderSection(locale: 'en' | 'ar' = 'en') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
        <TwoStepSection />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** Clicks a button that opens a form, once the status shows it, and waits for the form's chunk. */
const openForm = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name }));
  await screen.findByRole('button', { name: tt.cancel });
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const submit = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Off, "Turn on", password, Continue: the QR step. */
async function reachScan() {
  mockStartMfaSetup.mockResolvedValue(SETUP);
  const view = renderSection();
  await openForm(tt.turnOn);
  type(tt.passwordLabel, 'Current#Pass1');
  await submit(tt.continue);
  await screen.findByAltText(tt.qrAlt);
  return view;
}

/** The secrets are nowhere in the query or mutation caches. */
function expectNothingCached(secrets: string[]) {
  const cached = JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map(q => q.state.data),
    client
      .getMutationCache()
      .getAll()
      .map(mutation => mutation.state.data),
  ]);
  for (const secret of secrets) expect(cached).not.toContain(secret);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetMfaStatus.mockResolvedValue(OFF);
  mockGetProfile.mockResolvedValue(envelope({ authProvider: 'local' }));
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

describe('status', () => {
  it('holds the place while the status loads', () => {
    mockGetMfaStatus.mockReturnValue(new Promise(() => {}));
    const { container } = renderSection();
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
    expect(screen.queryByRole('button', { name: tt.turnOn })).toBeNull();
  });

  it('a failed status says so and retries', async () => {
    mockGetMfaStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(ON);
    renderSection();
    expect(await screen.findByText(tt.statusError)).toBeInTheDocument();
    await submit(tt.retry);
    expect(await screen.findByText(tt.onDescription)).toBeInTheDocument();
    expect(mockGetMfaStatus).toHaveBeenCalledTimes(2);
  });

  it('offline with nothing cached: the error with Retry, not an endless skeleton', async () => {
    onlineManager.setOnline(false);
    try {
      mockGetMfaStatus.mockResolvedValue(ON);
      const { container } = renderSection();
      expect(await screen.findByText(tt.statusError)).toBeInTheDocument();
      expect(container.querySelector('.animate-pulse')).toBeNull();
      expect(mockGetMfaStatus).not.toHaveBeenCalled();
      onlineManager.setOnline(true);
      await submit(tt.retry);
      expect(await screen.findByText(tt.onDescription)).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('off: explains it and offers to turn it on', async () => {
    renderSection();
    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(screen.getByText(tt.off)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: tt.turnOn })).toBeInTheDocument();
  });

  it('on: shows the backup codes left, new codes and turn off', async () => {
    mockGetMfaStatus.mockResolvedValue(ON);
    renderSection();
    expect(await screen.findByText('7 backup codes left')).toBeInTheDocument();
    expect(screen.getByText(tt.on)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: tt.newCodes })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: tt.turnOff })).toBeInTheDocument();
  });

  it('on with no backup codes left: says to get new ones', async () => {
    mockGetMfaStatus.mockResolvedValue(envelope({ isEnabled: true, backupCodesRemaining: 0 }));
    renderSection();
    expect(await screen.findByText('No backup codes left. Get new ones.')).toBeInTheDocument();
  });

  it('reads the new status shape, not the old nested one', async () => {
    // The old `{ mfa: { enabled } }` shape would read as off.
    mockGetMfaStatus.mockResolvedValue(envelope({ isEnabled: true, backupCodesRemaining: 1 }));
    renderSection();
    expect(await screen.findByText('1 backup code left')).toBeInTheDocument();
  });

  it('is written in Arabic, with the Arabic plural', async () => {
    mockGetMfaStatus.mockResolvedValue(envelope({ isEnabled: true, backupCodesRemaining: 2 }));
    renderSection('ar');
    expect(await screen.findByText('يبقى رمزان احتياطيان')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: ar.dashboard.twoStep.title })).toBeInTheDocument();
  });
});

describe('turning it on', () => {
  it('a password account must type its password', async () => {
    renderSection();
    await openForm(tt.turnOn);
    await waitFor(() => expect(mockGetProfile).toHaveBeenCalled());
    await screen.findByLabelText(tt.passwordLabel);
    await submit(tt.continue);
    expect(screen.getByText(tt.passwordRequired)).toBeInTheDocument();
    expect(mockStartMfaSetup).not.toHaveBeenCalled();
  });

  it.each(['google', 'facebook', 'apple'])(
    'a %s account gets the password as optional, and may send none',
    async provider => {
      mockGetProfile.mockResolvedValue(envelope({ authProvider: provider }));
      mockStartMfaSetup.mockResolvedValue(SETUP);
      renderSection();
      await openForm(tt.turnOn);
      expect(await screen.findByLabelText(tt.passwordOptionalLabel)).toBeInTheDocument();
      expect(screen.getByText(tt.passwordOptionalHint)).toBeInTheDocument();
      await submit(tt.continue);
      expect(mockStartMfaSetup).toHaveBeenCalledWith({});
    },
  );

  it('an account stored with no provider reads as local, and may still send no password', async () => {
    // The server's socialSignInProvider reads a missing provider as local, but
    // re-authenticates by whether a password exists: empty is not refused here.
    mockGetProfile.mockResolvedValue(envelope({}));
    mockStartMfaSetup.mockResolvedValue(SETUP);
    renderSection();
    await openForm(tt.turnOn);
    await waitFor(() => expect(mockGetProfile).toHaveBeenCalled());
    expect(await screen.findByLabelText(tt.passwordLabel)).toBeInTheDocument();
    expect(screen.queryByText(tt.passwordOptionalHint)).toBeNull();
    await submit(tt.continue);
    expect(screen.queryByText(tt.passwordRequired)).toBeNull();
    expect(mockStartMfaSetup).toHaveBeenCalledWith({});
  });

  it('a social account with a password sends it', async () => {
    mockGetProfile.mockResolvedValue(envelope({ authProvider: 'google' }));
    mockStartMfaSetup.mockResolvedValue(SETUP);
    renderSection();
    await openForm(tt.turnOn);
    await screen.findByLabelText(tt.passwordOptionalLabel);
    type(tt.passwordOptionalLabel, 'Linked#Pass1');
    await submit(tt.continue);
    expect(mockStartMfaSetup).toHaveBeenCalledWith({ currentPassword: 'Linked#Pass1' });
  });

  it('shows the QR, the key with copy, and asks for six digits', async () => {
    await reachScan();
    expect(mockStartMfaSetup).toHaveBeenCalledWith({ currentPassword: 'Current#Pass1' });
    expect(screen.getByAltText(tt.qrAlt)).toHaveAttribute('src', 'data:image/png;base64,QR');
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    await submit(tt.copyKey);
    expect(writeText).toHaveBeenCalledWith('JBSWY3DPEHPK3PXP');
    expect(screen.getByText(tt.keyCopied)).toBeInTheDocument();

    type(tt.setupCodeLabel, '12345');
    await submit(tt.turnOn);
    expect(screen.getByText(tt.codeFormat)).toBeInTheDocument();
    expect(mockConfirmMfaSetup).not.toHaveBeenCalled();
    expectNothingCached(['JBSWY3DPEHPK3PXP', 'data:image/png;base64,QR']);
  });

  it('confirms, shows the backup codes once, and they are gone after "I saved them"', async () => {
    mockConfirmMfaSetup.mockResolvedValue(ENABLED);
    await reachScan();
    mockGetMfaStatus.mockResolvedValue(envelope({ isEnabled: true, backupCodesRemaining: 5 }));
    type(tt.setupCodeLabel, '123 456');
    await submit(tt.turnOn);

    expect(mockConfirmMfaSetup).toHaveBeenCalledWith({ code: '123456' });
    const list = await screen.findByRole('list', { name: tt.codes.title });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map(item => item.textContent),
    ).toEqual(CODES);
    // The status is read again after the change; the codes stay on screen meanwhile.
    await waitFor(() => expect(mockGetMfaStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('list', { name: tt.codes.title })).toBeInTheDocument();
    expectNothingCached(CODES);

    await submit(tt.codes.copyAll);
    expect(writeText).toHaveBeenCalledWith(CODES.join('\n'));
    expect(screen.getByText(tt.codes.copied)).toBeInTheDocument();

    click(tt.codes.saved);
    expect(screen.queryByRole('list', { name: tt.codes.title })).toBeNull();
    for (const code of CODES) expect(screen.queryByText(code)).toBeNull();
    expect(await screen.findByText('5 backup codes left')).toBeInTheDocument();
  });

  it('confirms with a code typed in Arabic-Indic digits', async () => {
    mockConfirmMfaSetup.mockResolvedValue(ENABLED);
    await reachScan();
    type(tt.setupCodeLabel, '١٢٣٤٥٦');
    await submit(tt.turnOn);
    expect(mockConfirmMfaSetup).toHaveBeenCalledWith({ code: '123456' });
  });

  it('a backup-code shape does not confirm a setup: the first code comes from the app', async () => {
    await reachScan();
    type(tt.setupCodeLabel, 'ab3d-ef7h');
    await submit(tt.turnOn);
    expect(screen.getByText(tt.codeFormat)).toBeInTheDocument();
    expect(mockConfirmMfaSetup).not.toHaveBeenCalled();
  });

  it('downloads the codes as a .txt and releases the file once the download has started', async () => {
    mockConfirmMfaSetup.mockResolvedValue(ENABLED);
    const createObjectURL = jest.fn(() => 'blob:codes');
    const revokeObjectURL = jest.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const anchorClick = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    await reachScan();
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);
    await screen.findByRole('list', { name: tt.codes.title });

    jest.useFakeTimers();
    try {
      click(tt.codes.download);
      expect(anchorClick).toHaveBeenCalledTimes(1);
      // Firefox and Safari start the download after click() returns: a URL
      // revoked at once can fail it. It is released 40 s later, as FileSaver does.
      expect(revokeObjectURL).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(39_999));
      expect(revokeObjectURL).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(1));
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:codes');
    } finally {
      jest.useRealTimers();
    }
    const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    // jsdom's Blob has no text(); FileReader reads it the same way.
    const text = await new Promise<string>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(text).toContain(tt.codes.fileHeading);
    for (const code of CODES) expect(text).toContain(code);
    anchorClick.mockRestore();
  });

  it('a failed copy offers the download instead', async () => {
    mockConfirmMfaSetup.mockResolvedValue(ENABLED);
    writeText.mockRejectedValue(new Error('denied'));
    await reachScan();
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);
    await submit(tt.codes.copyAll);
    expect(screen.getByText(tt.codes.copyFailed)).toBeInTheDocument();
  });

  it('cancel drops the QR and the key', async () => {
    await reachScan();
    click(tt.cancel);
    expect(screen.queryByAltText(tt.qrAlt)).toBeNull();
    expect(screen.queryByText('JBSWY3DPEHPK3PXP')).toBeNull();
    expect(screen.getByText(tt.offDescription)).toBeInTheDocument();
  });

  it('unmounting leaves the secret nowhere: not on the page, not in a cache', async () => {
    const view = await reachScan();
    view.unmount();
    expect(screen.queryByText('JBSWY3DPEHPK3PXP')).toBeNull();
    expectNothingCached(['JBSWY3DPEHPK3PXP', 'data:image/png;base64,QR']);
  });
});

describe('refusals', () => {
  it('CURRENT_PASSWORD_INCORRECT is shown on the password field', async () => {
    mockStartMfaSetup.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));
    renderSection();
    await openForm(tt.turnOn);
    type(tt.passwordLabel, 'Wrong#Pass1');
    await submit(tt.continue);
    expect(screen.getByText(tt.errors.currentPasswordIncorrect)).toBeInTheDocument();
    expect(screen.getByLabelText(tt.passwordLabel)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Server words.')).toBeNull();
  });

  it('RECENT_SIGN_IN_REQUIRED offers to sign in again, through the usual sign-out', async () => {
    mockGetProfile.mockResolvedValue(envelope({ authProvider: 'google' }));
    mockStartMfaSetup.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));
    renderSection();
    await openForm(tt.turnOn);
    await screen.findByLabelText(tt.passwordOptionalLabel);
    await submit(tt.continue);
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.recentSignInRequired);
    click(tt.signInAgain);
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('MFA_ALREADY_ENABLED closes the setup and reads the status again', async () => {
    mockStartMfaSetup.mockRejectedValue(refusal(409, 'MFA_ALREADY_ENABLED'));
    renderSection();
    await openForm(tt.turnOn);
    type(tt.passwordLabel, 'Current#Pass1');
    mockGetMfaStatus.mockResolvedValue(ON);
    await submit(tt.continue);
    expect(await screen.findByText('7 backup codes left')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.alreadyEnabled);
    expect(mockGetMfaStatus).toHaveBeenCalledTimes(2);
  });

  it('MFA_SETUP_NOT_FOUND (expired) offers to start again, without the old QR', async () => {
    mockConfirmMfaSetup.mockRejectedValue(refusal(400, 'MFA_SETUP_NOT_FOUND'));
    await reachScan();
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.setupExpired);
    click(tt.startAgain);
    expect(screen.queryByAltText(tt.qrAlt)).toBeNull();
    expect(screen.getByLabelText(tt.passwordLabel)).toHaveValue('');
  });

  it('VERIFICATION_CODE_INVALID is shown on the code field, and the QR stays', async () => {
    mockConfirmMfaSetup.mockRejectedValue(refusal(400, 'VERIFICATION_CODE_INVALID'));
    await reachScan();
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);
    expect(screen.getByText(tt.errors.codeInvalid)).toBeInTheDocument();
    expect(screen.getByLabelText(tt.setupCodeLabel)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByAltText(tt.qrAlt)).toBeInTheDocument();
  });

  it('MFA_TEMPORARILY_LOCKED (429) says to wait 15 minutes', async () => {
    mockConfirmMfaSetup.mockRejectedValue(refusal(429, 'MFA_TEMPORARILY_LOCKED'));
    await reachScan();
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.locked);
  });

  it("a failure with no code of this section's: the server's words", async () => {
    mockStartMfaSetup.mockRejectedValue(refusal(500, 'INTERNAL_ERROR'));
    renderSection();
    await openForm(tt.turnOn);
    type(tt.passwordLabel, 'Current#Pass1');
    await submit(tt.continue);
    expect(screen.getByRole('alert')).toHaveTextContent('Server words.');
  });

  it('no answer at all: the generic sentence, with no reference', async () => {
    mockStartMfaSetup.mockRejectedValue(new Error('Network Error'));
    renderSection();
    await openForm(tt.turnOn);
    type(tt.passwordLabel, 'Current#Pass1');
    await submit(tt.continue);
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.generic);
    expect(screen.getByRole('alert')).not.toHaveTextContent(
      en.common.errorReference.replace('{id}', ''),
    );
  });

  it.each(MFA_SETTINGS_ERROR_CODES.map(code => [code]))(
    '%s has copy in en, fr and ar',
    (code: MfaSettingsErrorCode) => {
      const key = MFA_ERROR_COPY[code].split('.')[1] as keyof typeof tt.errors;
      for (const messages of [en, fr, ar]) {
        expect(typeof messages.dashboard.twoStep.errors[key]).toBe('string');
      }
    },
  );
});

describe('when it is on', () => {
  beforeEach(() => mockGetMfaStatus.mockResolvedValue(ON));

  it('turns it off with an app code, then reads the status again', async () => {
    mockDisableMfa.mockResolvedValue(DISABLED);
    renderSection();
    await openForm(tt.turnOff);
    expect(screen.getByText(tt.disableDescription)).toBeInTheDocument();
    mockGetMfaStatus.mockResolvedValue(OFF);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.turnOff);
    expect(mockDisableMfa).toHaveBeenCalledWith({ code: '654321' });
    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(mockGetMfaStatus).toHaveBeenCalledTimes(2);
  });

  it('turns it off with a backup code typed in lower case with a dash', async () => {
    mockDisableMfa.mockResolvedValue(DISABLED);
    renderSection();
    await openForm(tt.turnOff);
    type(tt.anyCodeLabel, 'k7q2-m9xa');
    await submit(tt.turnOff);
    expect(mockDisableMfa).toHaveBeenCalledWith({ code: 'K7Q2M9XA' });
  });

  it('turns it off with an app code typed on an Arabic keyboard', async () => {
    mockDisableMfa.mockResolvedValue(DISABLED);
    renderSection();
    await openForm(tt.turnOff);
    type(tt.anyCodeLabel, '٦٥٤ ٣٢١');
    await submit(tt.turnOff);
    expect(mockDisableMfa).toHaveBeenCalledWith({ code: '654321' });
  });

  it('refuses a code of the wrong shape before sending', async () => {
    renderSection();
    await openForm(tt.turnOff);
    type(tt.anyCodeLabel, '12');
    await submit(tt.turnOff);
    expect(screen.getByText(tt.anyCodeFormat)).toBeInTheDocument();
    expect(mockDisableMfa).not.toHaveBeenCalled();
  });

  it('MFA_NOT_ENABLED on turn off closes the panel and reads the status again', async () => {
    mockDisableMfa.mockRejectedValue(refusal(400, 'MFA_NOT_ENABLED'));
    renderSection();
    await openForm(tt.turnOff);
    type(tt.anyCodeLabel, '654321');
    mockGetMfaStatus.mockResolvedValue(OFF);
    await submit(tt.turnOff);
    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.notEnabled);
  });

  it('a wrong code on turn off stays on the field', async () => {
    mockDisableMfa.mockRejectedValue(refusal(400, 'VERIFICATION_CODE_INVALID'));
    renderSection();
    await openForm(tt.turnOff);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.turnOff);
    expect(screen.getByText(tt.errors.codeInvalid)).toBeInTheDocument();
    expect(mockGetMfaStatus).toHaveBeenCalledTimes(1);
  });

  it('new backup codes: with a code, shown once, then the count is read again', async () => {
    mockRegenerateBackupCodes.mockResolvedValue(envelope({ backupCodes: CODES }));
    renderSection();
    await openForm(tt.newCodes);
    expect(screen.getByText(tt.regenerateDescription)).toBeInTheDocument();
    type(tt.anyCodeLabel, '654321');
    await submit(tt.newCodes);
    expect(mockRegenerateBackupCodes).toHaveBeenCalledWith({ code: '654321' });
    expect(await screen.findByRole('list', { name: tt.codes.title })).toBeInTheDocument();
    await waitFor(() => expect(mockGetMfaStatus).toHaveBeenCalledTimes(2));
    expectNothingCached(CODES);
    click(tt.codes.saved);
    expect(screen.queryByText(CODES[0]!)).toBeNull();
  });

  it('MFA_TEMPORARILY_LOCKED on new codes says to wait', async () => {
    mockRegenerateBackupCodes.mockRejectedValue(refusal(429, 'MFA_TEMPORARILY_LOCKED'));
    renderSection();
    await openForm(tt.newCodes);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.newCodes);
    expect(screen.getByRole('alert')).toHaveTextContent(tt.errors.locked);
  });
});

describe('other devices signed out', () => {
  /** The line the server's rule earns: turning two-step on or off ends every other session. */
  const signedOutLine = () => screen.queryByText(tt.otherDevicesSignedOut);

  it('turning it on says so with the backup codes', async () => {
    mockConfirmMfaSetup.mockResolvedValue(ENABLED);
    await reachScan();
    mockGetMfaStatus.mockResolvedValue(envelope({ isEnabled: true, backupCodesRemaining: 5 }));
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);

    await screen.findByRole('list', { name: tt.codes.title });
    expect(screen.getByRole('status')).toHaveTextContent(tt.otherDevicesSignedOut);
  });

  it('turning it off says so on the status', async () => {
    mockGetMfaStatus.mockResolvedValue(ON);
    mockDisableMfa.mockResolvedValue(DISABLED);
    renderSection();
    await openForm(tt.turnOff);
    mockGetMfaStatus.mockResolvedValue(OFF);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.turnOff);

    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(tt.otherDevicesSignedOut);
    // Gone once another form opens.
    await openForm(tt.turnOn);
    expect(signedOutLine()).toBeNull();
  });

  it('new backup codes sign nothing out, so they do not say it', async () => {
    mockGetMfaStatus.mockResolvedValue(ON);
    mockRegenerateBackupCodes.mockResolvedValue(envelope({ backupCodes: CODES }));
    renderSection();
    await openForm(tt.newCodes);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.newCodes);

    expect(await screen.findByRole('list', { name: tt.codes.title })).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
    click(tt.codes.saved);
    expect(await screen.findByText(tt.onDescription)).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
  });

  it('a refused turn off does not say it', async () => {
    mockGetMfaStatus.mockResolvedValue(ON);
    mockDisableMfa.mockRejectedValue(refusal(400, 'MFA_NOT_ENABLED'));
    renderSection();
    await openForm(tt.turnOff);
    type(tt.anyCodeLabel, '654321');
    mockGetMfaStatus.mockResolvedValue(OFF);
    await submit(tt.turnOff);

    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
  });

  it('is written in French and Arabic', () => {
    expect(fr.dashboard.twoStep.otherDevicesSignedOut).not.toBe(tt.otherDevicesSignedOut);
    expect(ar.dashboard.twoStep.otherDevicesSignedOut).not.toBe(tt.otherDevicesSignedOut);
  });

  it('turning it off in Arabic says it in Arabic', async () => {
    mockGetMfaStatus.mockResolvedValue(ON);
    mockDisableMfa.mockResolvedValue(DISABLED);
    renderSection('ar');
    const at = ar.dashboard.twoStep;
    fireEvent.click(await screen.findByRole('button', { name: at.turnOff }));
    await screen.findByRole('button', { name: at.cancel });
    mockGetMfaStatus.mockResolvedValue(OFF);
    type(at.anyCodeLabel, '654321');
    await submit(at.turnOff);

    expect(await screen.findByText(at.offDescription)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(at.otherDevicesSignedOut);
  });

  /** Turns two-step on from the QR step with the given answer. */
  async function turnOnWith(answer: OtherSessions) {
    mockConfirmMfaSetup.mockResolvedValue(enabled(answer));
    await reachScan();
    mockGetMfaStatus.mockResolvedValue(envelope({ isEnabled: true, backupCodesRemaining: 5 }));
    type(tt.setupCodeLabel, '123456');
    await submit(tt.turnOn);
    await screen.findByRole('list', { name: tt.codes.title });
  }

  /** Turns two-step off from the status with the given answer. */
  async function turnOffWith(answer: OtherSessions) {
    mockGetMfaStatus.mockResolvedValue(ON);
    mockDisableMfa.mockResolvedValue(disabled(answer));
    renderSection();
    await openForm(tt.turnOff);
    mockGetMfaStatus.mockResolvedValue(OFF);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.turnOff);
  }

  it('turning it on with no other session signed out does not say it', async () => {
    await turnOnWith('unchanged');
    expect(signedOutLine()).toBeNull();
    expect(screen.queryByText(tt.signedOutEverywhere)).toBeNull();
  });

  it('turning it off with no other session signed out does not say it', async () => {
    await turnOffWith('unchanged');
    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
    expect(screen.queryByText(tt.signedOutEverywhere)).toBeNull();
  });

  it('turning it on when this device was signed out too: says so with the codes, and "I saved them" signs in again', async () => {
    await turnOnWith('all-ended');

    expect(screen.getByRole('alert')).toHaveTextContent(tt.signedOutEverywhere);
    expect(signedOutLine()).toBeNull();
    // The codes stay on screen: nothing is read that a dead session would turn into a sign-out.
    expect(mockGetMfaStatus).toHaveBeenCalledTimes(1);
    expect(mockLogout).not.toHaveBeenCalled();
    click(tt.codes.saved);
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('turning it off when this device was signed out too: says so, and offers to sign in again', async () => {
    await turnOffWith('all-ended');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(tt.signedOutEverywhere);
    expect(screen.getByText(tt.offDescription)).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
    expect(mockGetMfaStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(within(alert).getByRole('button', { name: tt.signInAgain }));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('the line goes when the status changes underneath (turned on elsewhere)', async () => {
    await turnOffWith('ended');
    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(signedOutLine()).not.toBeNull();

    mockGetMfaStatus.mockResolvedValue(ON);
    await act(async () => {
      await client.invalidateQueries();
    });

    expect(await screen.findByText(tt.onDescription)).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
    // Off again elsewhere: the old line does not come back.
    mockGetMfaStatus.mockResolvedValue(OFF);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(await screen.findByText(tt.offDescription)).toBeInTheDocument();
    expect(signedOutLine()).toBeNull();
  });

  it('signed out everywhere is written in French and Arabic', () => {
    expect(fr.dashboard.twoStep.signedOutEverywhere).not.toBe(tt.signedOutEverywhere);
    expect(ar.dashboard.twoStep.signedOutEverywhere).not.toBe(tt.signedOutEverywhere);
  });
});

describe('the sessions list after a change', () => {
  const SESSIONS = ['settings', 'sessions'];

  it.each<[string, () => Promise<void>]>([
    [
      'turning it on',
      async () => {
        mockConfirmMfaSetup.mockResolvedValue(ENABLED);
        await reachScan();
        client.setQueryData(SESSIONS, []);
        type(tt.setupCodeLabel, '123456');
        await submit(tt.turnOn);
        await screen.findByRole('list', { name: tt.codes.title });
      },
    ],
    [
      'turning it off',
      async () => {
        mockGetMfaStatus.mockResolvedValue(ON);
        mockDisableMfa.mockResolvedValue(DISABLED);
        renderSection();
        await openForm(tt.turnOff);
        client.setQueryData(SESSIONS, []);
        type(tt.anyCodeLabel, '654321');
        await submit(tt.turnOff);
      },
    ],
  ])('%s reads it again: the ended devices leave it', async (_label, change) => {
    await change();
    await waitFor(() => expect(client.getQueryState(SESSIONS)?.isInvalidated).toBe(true));
  });

  it('new backup codes end nothing: the list is kept', async () => {
    mockGetMfaStatus.mockResolvedValue(ON);
    mockRegenerateBackupCodes.mockResolvedValue(envelope({ backupCodes: CODES }));
    renderSection();
    await openForm(tt.newCodes);
    client.setQueryData(SESSIONS, []);
    type(tt.anyCodeLabel, '654321');
    await submit(tt.newCodes);
    await screen.findByRole('list', { name: tt.codes.title });
    expect(client.getQueryState(SESSIONS)?.isInvalidated).toBe(false);
  });
});
