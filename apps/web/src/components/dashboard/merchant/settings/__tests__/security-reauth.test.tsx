/**
 * The merchant settings' danger zone asks who it is before it acts (OWASP
 * ASVS 4.0.3 3.3.4), the same way the Sessions tab does:
 *
 * - "Log out all devices" opens an inline confirm, and once every session
 *   ended (this one too) the page signs out here;
 * - "Delete account" keeps its typed word and gains the same step.
 *
 * A password account gets the field; a Google, Facebook or Apple account gets
 * none until the server says it also has a password; a sign-in too old is
 * offered "sign in again". A refusal changes nothing on the page.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { SettingsPage } from '../settings-page';

const mockGetProfile = jest.fn();
const mockLogoutAll = jest.fn();
const mockDeleteAccount = jest.fn();
const mockLogout = jest.fn();

jest.mock('@/services/settings.service', () => ({
  settingsService: {
    getProfile: () => mockGetProfile(),
    getSessions: () => new Promise(() => {}),
    getMfaStatus: () => new Promise(() => {}),
    logoutAll: (payload: unknown) => mockLogoutAll(payload),
    deleteAccount: (payload: unknown) => mockDeleteAccount(payload),
  },
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ logout: mockLogout }) }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
// Covered by its own suite.
jest.mock('@/components/dashboard/security/two-step-section', () => ({
  TwoStepSection: () => null,
}));

const MESSAGES = { en, fr, ar } as const;
const settings = en.dashboard.settings;

/** The confirm field's label, as the dialog renders it: the word it names, in that language. */
const confirmLabel = (m: typeof settings) =>
  m.security.deleteConfirm.replace('{word}', m.security.deleteConfirmWord);
const sessions = settings.sessions;
const twoStep = en.dashboard.twoStep;
const reauth = en.dashboard.reauth;

const profile = (authProvider: string | undefined) =>
  Promise.resolve({
    data: {
      data: {
        ...(authProvider === undefined ? {} : { authProvider }),
        email: 'a@example.tn',
        firstName: 'Amel',
        lastName: 'B',
        role: 'merchant',
      },
    },
  });

const refusal = (status: number, code: string) =>
  Object.assign(new Error('refused'), {
    response: { status, data: { code, message: 'Server words.' } },
  });

/** jsdom cannot navigate: the hard navigation after deleting is recorded here. */
let navigatedTo: string | null = null;
const originalLocation = window.location;

beforeEach(() => {
  jest.clearAllMocks();
  mockLogoutAll.mockReset();
  mockDeleteAccount.mockReset();
  navigatedTo = null;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...originalLocation,
      get href() {
        return 'http://localhost/en/merchant/settings';
      },
      set href(destination: string) {
        navigatedTo = destination;
      },
    },
  });
});

afterAll(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

async function securityTabFor(
  authProvider: string | undefined,
  locale: keyof typeof MESSAGES = 'en',
) {
  mockGetProfile.mockReturnValue(profile(authProvider));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <SettingsPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  // Radix tabs switch on mouse down.
  fireEvent.mouseDown(
    screen.getByRole('tab', { name: MESSAGES[locale].dashboard.settings.tabs.security }),
  );
  await screen.findByText(MESSAGES[locale].dashboard.settings.security.dangerZone);
  return client;
}

describe('"Log out all devices" confirms first', () => {
  async function openForm(label: string | null): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole('button', { name: settings.security.logoutAll }));
    const form = screen.getByRole('form', { name: sessions.confirmAll });
    if (label === null) {
      await waitFor(() => expect(form.querySelector('input')).toBeNull());
    } else {
      await within(form).findByLabelText(label);
    }
    return form;
  }

  const submit = (form: HTMLElement) =>
    fireEvent.click(within(form).getByRole('button', { name: sessions.signOut }));

  it('a password account: nothing is sent without the password; with it, every device and then this page sign out', async () => {
    await securityTabFor('local');
    const form = await openForm(twoStep.passwordLabel);
    expect(mockLogoutAll).not.toHaveBeenCalled();

    submit(form);
    expect(await within(form).findByText(twoStep.passwordRequired)).toBeInTheDocument();
    expect(mockLogoutAll).not.toHaveBeenCalled();

    mockLogoutAll.mockResolvedValue({ data: { data: { message: 'ok' } } });
    fireEvent.change(within(form).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'my secret' },
    });
    submit(form);

    await waitFor(() =>
      expect(mockLogoutAll).toHaveBeenCalledWith({ currentPassword: 'my secret' }),
    );
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
  });

  it('a social account: no field, nothing typed, a sign-in too old offers to sign in again', async () => {
    await securityTabFor('google');
    const form = await openForm(null);
    mockLogoutAll.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));

    submit(form);

    const alert = await within(form).findByRole('alert');
    expect(mockLogoutAll).toHaveBeenCalledWith({});
    expect(alert).toHaveTextContent(sessions.errors.recentSignInRequired);
    expect(mockLogout).not.toHaveBeenCalled();
    fireEvent.click(within(alert).getByRole('button', { name: twoStep.signInAgain }));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('a social account with a linked password: the reply opens the field', async () => {
    await securityTabFor('apple');
    const form = await openForm(null);
    mockLogoutAll.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));

    submit(form);

    expect(await within(form).findByLabelText(twoStep.passwordLabel)).toBeInTheDocument();
    expect(within(form).getByText(reauth.passwordNeeded)).toBeInTheDocument();
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it.each([
    ['the throttle', refusal(429, 'TOO_MANY_REQUESTS'), reauth.errors.tooManyAttempts],
    [
      'the per-account lock',
      refusal(429, 'REAUTH_TEMPORARILY_LOCKED'),
      twoStep.errors.reauthLocked,
    ],
  ])('%s: translated, and this page stays signed in', async (_label, error, sentence) => {
    await securityTabFor('local');
    const form = await openForm(twoStep.passwordLabel);
    mockLogoutAll.mockRejectedValue(error);
    fireEvent.change(within(form).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'my secret' },
    });

    submit(form);

    expect(await within(form).findByRole('alert')).toHaveTextContent(sentence);
    expect(screen.queryByText('Server words.')).toBeNull();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(within(form).getByLabelText(twoStep.passwordLabel)).toHaveValue('');
  });

  it("a server error: the server's words, and this page stays signed in", async () => {
    await securityTabFor('local');
    const form = await openForm(twoStep.passwordLabel);
    mockLogoutAll.mockRejectedValue(refusal(500, 'INTERNAL_ERROR'));
    fireEvent.change(within(form).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'my secret' },
    });

    submit(form);

    expect(await within(form).findByRole('alert')).toHaveTextContent('Server words.');
    expect(mockLogout).not.toHaveBeenCalled();
    expect(within(form).getByLabelText(twoStep.passwordLabel)).toHaveValue('');
  });

  it('Cancel closes the form and signs nothing out', async () => {
    await securityTabFor('local');
    const form = await openForm(twoStep.passwordLabel);
    fireEvent.click(within(form).getByRole('button', { name: twoStep.cancel }));
    expect(screen.queryByRole('form', { name: sessions.confirmAll })).toBeNull();
    expect(mockLogoutAll).not.toHaveBeenCalled();
  });

  it.each(['fr', 'ar'] as const)('asks in %s', async locale => {
    await securityTabFor('local', locale);
    const m = MESSAGES[locale].dashboard.settings;
    fireEvent.click(screen.getByRole('button', { name: m.security.logoutAll }));
    expect(screen.getByRole('form', { name: m.sessions.confirmAll })).toBeInTheDocument();
  });
});

describe('"Delete account" re-authenticates', () => {
  async function openDialog(label: string | null): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole('button', { name: settings.security.deleteAccount }));
    const dialog = await screen.findByRole('dialog');
    if (label === null) {
      await waitFor(() =>
        expect(within(dialog).queryByLabelText(twoStep.passwordOptionalLabel)).toBeNull(),
      );
      expect(within(dialog).queryByLabelText(twoStep.passwordLabel)).toBeNull();
    } else {
      await within(dialog).findByLabelText(label);
    }
    return dialog;
  }

  const typeWord = (dialog: HTMLElement) =>
    fireEvent.change(within(dialog).getByLabelText(confirmLabel(settings)), {
      target: { value: 'DELETE' },
    });

  const deleteButton = (dialog: HTMLElement) =>
    within(dialog).getByRole('button', { name: settings.security.deleteAccount });

  it('a password account: the word, then the password; the account is deleted and the page leaves', async () => {
    await securityTabFor('local');
    const dialog = await openDialog(twoStep.passwordLabel);
    expect(deleteButton(dialog)).toBeDisabled();

    typeWord(dialog);
    fireEvent.click(deleteButton(dialog));
    expect(await within(dialog).findByText(twoStep.passwordRequired)).toBeInTheDocument();
    expect(mockDeleteAccount).not.toHaveBeenCalled();

    mockDeleteAccount.mockResolvedValue({ data: { data: { message: 'ok' } } });
    fireEvent.change(within(dialog).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'my secret' },
    });
    fireEvent.click(deleteButton(dialog));

    await waitFor(() =>
      expect(mockDeleteAccount).toHaveBeenCalledWith({ currentPassword: 'my secret' }),
    );
    await waitFor(() => expect(navigatedTo).toBe('/'));
  });

  it('a wrong password: said under the field, emptied, the dialog open, nothing left', async () => {
    await securityTabFor('local');
    const dialog = await openDialog(twoStep.passwordLabel);
    mockDeleteAccount.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));
    typeWord(dialog);
    fireEvent.change(within(dialog).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'wrong' },
    });

    fireEvent.click(deleteButton(dialog));

    expect(
      await within(dialog).findByText(twoStep.errors.currentPasswordIncorrect),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText(twoStep.passwordLabel)).toHaveValue('');
    expect(within(dialog).getByLabelText(confirmLabel(settings))).toHaveValue('DELETE');
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(navigatedTo).toBeNull();
  });

  it('a social account: no field, empty body; a sign-in too old offers to sign in again', async () => {
    await securityTabFor('facebook');
    const dialog = await openDialog(null);
    mockDeleteAccount.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));
    typeWord(dialog);

    fireEvent.click(deleteButton(dialog));

    const alert = await within(dialog).findByRole('alert');
    expect(mockDeleteAccount).toHaveBeenCalledWith({});
    expect(alert).toHaveTextContent(settings.security.deleteRecentSignInRequired);
    fireEvent.click(within(alert).getByRole('button', { name: twoStep.signInAgain }));
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(navigatedTo).toBeNull();
  });

  it('a social account with a linked password: the reply opens the field, then it is sent', async () => {
    await securityTabFor('google');
    const dialog = await openDialog(null);
    mockDeleteAccount.mockRejectedValueOnce(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));
    typeWord(dialog);

    fireEvent.click(deleteButton(dialog));

    const field = await within(dialog).findByLabelText(twoStep.passwordLabel);
    expect(within(dialog).getByText(reauth.passwordNeeded)).toBeInTheDocument();
    mockDeleteAccount.mockResolvedValue({ data: { data: { message: 'ok' } } });
    fireEvent.change(field, { target: { value: 'linked secret' } });
    fireEvent.click(deleteButton(dialog));
    await waitFor(() =>
      expect(mockDeleteAccount).toHaveBeenLastCalledWith({ currentPassword: 'linked secret' }),
    );
  });

  it('an account stored with no provider: the field shows, and empty may still be sent', async () => {
    await securityTabFor(undefined);
    const dialog = await openDialog(twoStep.passwordLabel);
    mockDeleteAccount.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));
    typeWord(dialog);

    fireEvent.click(deleteButton(dialog));

    await waitFor(() => expect(mockDeleteAccount).toHaveBeenCalledWith({}));
  });

  it.each([
    ['the throttle', refusal(429, 'TOO_MANY_REQUESTS'), reauth.errors.tooManyAttempts],
    [
      'the per-account lock',
      refusal(429, 'REAUTH_TEMPORARILY_LOCKED'),
      twoStep.errors.reauthLocked,
    ],
    [
      'no answer',
      Object.assign(new Error('Network Error'), { request: {} }),
      reauth.errors.generic,
    ],
  ])('%s: translated, the dialog stays, the password emptied', async (_label, error, sentence) => {
    await securityTabFor('local');
    const dialog = await openDialog(twoStep.passwordLabel);
    mockDeleteAccount.mockRejectedValue(error);
    typeWord(dialog);
    fireEvent.change(within(dialog).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'my secret' },
    });

    fireEvent.click(deleteButton(dialog));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    expect(screen.queryByText('Server words.')).toBeNull();
    expect(within(dialog).getByLabelText(twoStep.passwordLabel)).toHaveValue('');
    expect(navigatedTo).toBeNull();
  });

  it('closing the dialog forgets the word and the password', async () => {
    await securityTabFor('local');
    let dialog = await openDialog(twoStep.passwordLabel);
    typeWord(dialog);
    fireEvent.change(within(dialog).getByLabelText(twoStep.passwordLabel), {
      target: { value: 'half typed' },
    });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openDialog(twoStep.passwordLabel);
    expect(within(dialog).getByLabelText(confirmLabel(settings))).toHaveValue('');
    expect(within(dialog).getByLabelText(twoStep.passwordLabel)).toHaveValue('');
  });
});

/*
 * The confirm word was always the English DELETE, while French and Arabic told
 * the reader to type SUPPRIMER / حذف: the button never enabled for them. The
 * word is now the one the label names, in the reader's language.
 */
describe.each(['fr', 'ar'] as const)('the delete confirm word in %s', locale => {
  it('is the word the label names; the English word does not confirm', async () => {
    await securityTabFor('local', locale);
    const m = MESSAGES[locale].dashboard.settings;
    fireEvent.click(screen.getByRole('button', { name: m.security.deleteAccount }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText(confirmLabel(m));
    const submit = within(dialog).getByRole('button', { name: m.security.deleteAccount });

    fireEvent.change(field, { target: { value: 'DELETE' } });
    expect(submit).toBeDisabled();

    fireEvent.change(field, { target: { value: ` ${m.security.deleteConfirmWord} ` } });
    expect(submit).toBeEnabled();
  });
});
