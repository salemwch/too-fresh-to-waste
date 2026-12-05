import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminSettingsPage from '../page';

/**
 * The system configuration page: its header buttons and import dialog were
 * English in every language, and a save, a rollback, a check or an import
 * that failed said nothing (the dialog just sat there). Each failure now
 * shows the server's reason and its reference, or the page's own line when
 * no answer came, and the page speaks the reader's language.
 */

const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), {
    error: (...args: unknown[]) => mockToastError(...args),
    success: jest.fn(),
    dismiss: jest.fn(),
  }),
}));
jest.mock('@/services/admin.service', () => ({ adminService: { exportConfig: jest.fn() } }));

type Options = { onSuccess?: (result?: unknown) => void; onError?: (error: unknown) => void };
const mockSave = jest.fn<void, [unknown, Options]>();
const mockRollback = jest.fn<void, [unknown, Options]>();
const mockValidate = jest.fn<void, [unknown, Options]>();
const mockImport = jest.fn<void, [unknown, Options]>();

const config = {
  id: 'c1',
  version: '7',
  isActive: true,
  platformSettings: {
    maintenanceMode: false,
    allowNewRegistrations: true,
    requireEstablishmentApproval: true,
    maxOffersPerEstablishment: 10,
    defaultOfferExpirationHours: 24,
    minOrderValue: 1,
    maxOrderValue: 500,
    platformCommissionRate: 19,
    autoRefundTimeoutHours: 48,
  },
  notificationSettings: {
    emailEnabled: true,
    smsEnabled: false,
    pushNotificationsEnabled: true,
    adminEmailAlerts: true,
    orderConfirmationEnabled: true,
    orderReminderEnabled: true,
    promotionalEmailsEnabled: false,
  },
  securitySettings: {
    maxLoginAttempts: 5,
    loginAttemptWindow: 15,
    accountLockoutDuration: 30,
    passwordMinLength: 8,
    passwordRequireSpecialChar: true,
    passwordRequireNumbers: true,
    passwordRequireUppercase: true,
    sessionTimeout: 60,
    twoFactorAuthRequired: false,
  },
  paymentSettings: {
    stripeEnabled: false,
    paypalEnabled: false,
    minimumPayoutAmount: 50,
    payoutFrequency: 'weekly',
    automaticPayouts: false,
    refundProcessingDays: 5,
  },
  lastModifiedBy: 'a',
  createdBy: 'a',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const HISTORY = [
  { ...config, version: '7', isActive: true, description: 'now' },
  { ...config, id: 'c0', version: '6', isActive: false, description: 'before' },
];

jest.mock('@/hooks/use-admin', () => ({
  useSystemConfig: () => ({ data: config, isLoading: false }),
  useConfigHistory: () => ({ data: HISTORY }),
  useUpdateSystemConfig: () => ({ mutate: mockSave, isPending: false }),
  useRollbackConfig: () => ({ mutate: mockRollback, isPending: false }),
  useImportConfig: () => ({ mutate: mockImport, isPending: false }),
  useValidateConfigImport: () => ({ mutate: mockValidate, isPending: false }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const REFUSED = {
  response: {
    status: 409,
    data: { code: 'CONFIG_CONFLICT', message: 'Une autre version est active.', errorId: 'ERR-44' },
  },
};

/** Every English line the page used to hard-code. */
const OLD_ENGLISH = [
  'Import Configuration',
  'Paste a previously exported configuration JSON',
  'Apply Import',
  'Validate',
  'Invalid JSON format',
  'Configuration is valid',
  'Validation failed',
];

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminSettingsPage />
    </NextIntlClientProvider>,
  );
  return MESSAGES[locale].dashboard.admin.settings;
}

function expectNoOldEnglish() {
  const text = document.body.textContent ?? '';
  for (const line of OLD_ENGLISH) expect(text).not.toContain(line);
}

function openImport(locale: Locale, json: string) {
  const t = renderIn(locale);
  fireEvent.click(screen.getByRole('button', { name: t.import }));
  const dialog = screen.getByRole('dialog', { name: t.importDialog.title });
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: json } });
  return { t, dialog };
}

describe.each(['fr', 'ar'] as const)('in %s', locale => {
  it('the header and the import dialog speak the page language', () => {
    const header = renderIn(locale);
    expect(screen.getByRole('button', { name: header.export })).toBeInTheDocument();
    // "Exporter" contains "Export", so the old label is checked as a whole name.
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    cleanup();

    const { t, dialog } = openImport(locale, '{"platformSettings":{}}');
    expect(within(dialog).getByText(t.importDialog.description)).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: t.importDialog.validate }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: t.importDialog.apply })).toBeInTheDocument();
    expect(screen.getByText(t.history.current)).toBeInTheDocument();
    expectNoOldEnglish();
  });

  it('text that is not JSON is said in the page language, and nothing is sent', () => {
    const { t, dialog } = openImport(locale, '{ not json');
    fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog.validate }));

    expect(within(dialog).getByText(t.importDialog.invalidJson)).toBeInTheDocument();
    expect(mockValidate).not.toHaveBeenCalled();
    expectNoOldEnglish();
  });

  it('a valid check says so in the page language', () => {
    mockValidate.mockImplementation((_d, o) => o.onSuccess?.({ valid: true }));
    const { t, dialog } = openImport(locale, '{"platformSettings":{}}');
    fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog.validate }));

    expect(within(dialog).getByText(t.importDialog.valid)).toBeInTheDocument();
  });

  it('an invalid check with no reasons says so in the page language', () => {
    mockValidate.mockImplementation((_d, o) => o.onSuccess?.({ valid: false }));
    const { t, dialog } = openImport(locale, '{"platformSettings":{}}');
    fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog.validate }));

    expect(within(dialog).getByText(t.importDialog.invalid)).toBeInTheDocument();
    expectNoOldEnglish();
  });
});

describe('the import dialog when the server fails', () => {
  it.each([
    ['check', mockValidate, 'validate' as const],
    ['import', mockImport, 'apply' as const],
  ])("%s refused: the server's reason and reference, in the dialog", (_n, mutate, button) => {
    mockValidate.mockImplementation((_d, o) => o.onSuccess?.({ valid: true }));
    mutate.mockImplementation((_d, o) => o.onError?.(REFUSED));
    const { t, dialog } = openImport('fr', '{"platformSettings":{}}');
    if (button === 'apply') {
      fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog.validate }));
    }

    fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog[button] }));

    const alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent('Une autre version est active.');
    expect(alert).toHaveTextContent(fr.common.errorReference.replace('{id}', 'ERR-44'));
    // Still open, with what was pasted, to try again.
    expect(within(dialog).getByRole('textbox')).toHaveValue('{"platformSettings":{}}');
  });

  it.each([
    ['check', mockValidate, 'validate' as const, 'validateFailed' as const],
    ['import', mockImport, 'apply' as const, 'importFailed' as const],
  ])('%s with no answer: its own line, no reference', (_n, mutate, button, fallback) => {
    mockValidate.mockImplementation((_d, o) => o.onSuccess?.({ valid: true }));
    mutate.mockImplementation((_d, o) => o.onError?.(new Error('Network Error')));
    const { t, dialog } = openImport('ar', '{"platformSettings":{}}');
    if (button === 'apply') {
      fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog.validate }));
    }

    fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog[button] }));

    const alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent(t.importDialog[fallback]);
    expect(alert).not.toHaveTextContent(/ERR-|Network Error/u);
  });

  it('typing again takes the failure down', () => {
    mockValidate.mockImplementation((_d, o) => o.onError?.(REFUSED));
    const { t, dialog } = openImport('en', '{"platformSettings":{}}');
    fireEvent.click(within(dialog).getByRole('button', { name: t.importDialog.validate }));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();

    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '{}' } });

    expect(within(dialog).queryByRole('alert')).toBeNull();
  });
});

describe('a save or a rollback that fails', () => {
  async function confirmSave(locale: Locale) {
    const t = renderIn(locale);
    fireEvent.click(screen.getByRole('button', { name: t.saveChanges }));
    const dialog = await screen.findByRole('dialog', { name: t.confirmSave.title });
    fireEvent.click(within(dialog).getByRole('button', { name: t.saveChanges }));
    return { t, dialog };
  }

  it("save refused: the server's reason and reference, and the dialog stays open", async () => {
    mockSave.mockImplementation((_d, o) => o.onError?.(REFUSED));
    const { dialog } = await confirmSave('fr');

    expect(mockToastError).toHaveBeenCalledWith(
      'Une autre version est active.',
      expect.objectContaining({ description: fr.common.errorReference.replace('{id}', 'ERR-44') }),
    );
    expect(dialog).toBeInTheDocument();
  });

  it('save with no answer: the page says it failed, in its language', async () => {
    mockSave.mockImplementation((_d, o) => o.onError?.(new Error('Network Error')));
    const { t } = await confirmSave('ar');

    expect(mockToastError).toHaveBeenCalledWith(
      t.saveError,
      expect.objectContaining({ description: undefined }),
    );
  });

  it("rollback refused: the server's reason and reference", async () => {
    mockRollback.mockImplementation((_d, o) => o.onError?.(REFUSED));
    const t = renderIn('fr');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t.history.rollback, 'u') }));
    const dialog = await screen.findByRole('dialog', { name: t.history.confirmRollback.title });

    fireEvent.click(within(dialog).getByRole('button', { name: t.history.rollback }));

    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        'Une autre version est active.',
        expect.objectContaining({
          description: fr.common.errorReference.replace('{id}', 'ERR-44'),
        }),
      ),
    );
    expect(mockRollback).toHaveBeenCalledWith('6', expect.anything());
  });

  it('rollback with no answer: the page says it failed, in its language', async () => {
    mockRollback.mockImplementation((_d, o) => o.onError?.(new Error('Network Error')));
    const t = renderIn('ar');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t.history.rollback, 'u') }));
    const dialog = await screen.findByRole('dialog', { name: t.history.confirmRollback.title });

    fireEvent.click(within(dialog).getByRole('button', { name: t.history.rollback }));

    expect(mockToastError).toHaveBeenCalledWith(t.rollbackFailed, expect.anything());
  });
});
