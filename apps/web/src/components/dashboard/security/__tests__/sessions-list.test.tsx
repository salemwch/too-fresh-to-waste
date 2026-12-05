/**
 * The signed-in devices list: loading, failed (with Retry), empty, and a list
 * where the current device is marked and every other one can be signed out.
 * It is on every page where a dashboard account manages its own security: the
 * merchant settings' Sessions tab and the admin security page (admins and
 * moderators had no way to see or end their sessions before).
 *
 * Signing another device out, or all of them, asks again who it is first
 * (OWASP ASVS 4.0.3 3.3.4), inline, for every account: the current password
 * when the account has one; a Google, Facebook or Apple account types nothing
 * (a recent sign-in instead) until the server says it also has a password.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { toast } from 'sonner';

import AdminSecurityPage from '@/app/[locale]/(admin)/admin/security/page';
import { SettingsPage } from '@/components/dashboard/merchant/settings/settings-page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { SessionsList } from '../sessions-list';

const mockGetSessions = jest.fn();
const mockTerminateSession = jest.fn();
const mockEndOtherSessions = jest.fn();
const mockGetProfile = jest.fn();
const mockLogout = jest.fn();

jest.mock('@/services/settings.service', () => ({
  settingsService: {
    getSessions: () => mockGetSessions(),
    terminateSession: (id: string, payload: unknown) => mockTerminateSession(id, payload),
    endOtherSessions: (payload: unknown) => mockEndOtherSessions(payload),
    getProfile: () => mockGetProfile(),
    getMfaStatus: () => new Promise(() => {}),
  },
}));
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ logout: mockLogout }) }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
// Covered by its own suite; here only the sessions list.
jest.mock('@/components/dashboard/security/two-step-section', () => ({
  TwoStepSection: () => null,
}));
const emptyQuery = { data: undefined, isLoading: false, isRefetchError: false };
const idleMutation = { mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false };
jest.mock('@/hooks/use-admin', () => ({
  useSecurityStats: () => emptyQuery,
  useLockedAccounts: () => emptyQuery,
  useFailedLoginAttempts: () => emptyQuery,
  useUnlockAccount: () => idleMutation,
  useClearIpBlocks: () => idleMutation,
}));

const MESSAGES = { en, fr, ar } as const;
const copy = en.dashboard.settings.sessions;
const twoStep = en.dashboard.twoStep;
const reauth = en.dashboard.reauth;

/** `GET /auth/sessions` as the interceptor hands it over: `{ success, sessions }` under `data`. */
const answer = (sessions: unknown[]) =>
  Promise.resolve({ data: { data: { success: true, sessions } } });

/** `GET /users/profile`, for an account signing in the way given (`undefined`: none stored). */
const profile = (authProvider: string | undefined) =>
  Promise.resolve({
    data: {
      data: { ...(authProvider === undefined ? {} : { authProvider }), email: 'a@example.tn' },
    },
  });

/** A refusal as the API sends it. */
const refusal = (status: number, code: string) =>
  Object.assign(new Error('refused'), {
    response: { status, data: { code, message: 'Server words.' } },
  });

const THIS_DEVICE = {
  sessionId: 'current',
  deviceInfo: { deviceName: 'Windows', browser: 'Chrome', ipAddress: '10.0.0.1' },
  lastActivityAt: '2026-11-10T09:00:00.000Z',
  isCurrentSession: true,
};
const PHONE = {
  sessionId: 'phone',
  deviceInfo: { platform: 'Android' },
  createdAt: '2026-11-01T09:00:00.000Z',
  isCurrentSession: false,
};
const TABLET = {
  sessionId: 'tablet',
  deviceInfo: { platform: 'iPad' },
  createdAt: '2026-11-02T09:00:00.000Z',
  isCurrentSession: false,
};

let client: QueryClient;

function renderIn(node: React.ReactNode, locale: keyof typeof MESSAGES = 'en') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        {node}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetSessions.mockReset();
  mockTerminateSession.mockReset();
  mockEndOtherSessions.mockReset();
  mockGetProfile.mockReset().mockReturnValue(new Promise(() => {}));
});

describe('SessionsList', () => {
  it('holds the place with skeletons while the list loads, and shows no list yet', () => {
    mockGetSessions.mockReturnValue(new Promise(() => {}));
    renderIn(<SessionsList />);
    expect(screen.getByTestId('sessions-loading').children).toHaveLength(3);
    expect(screen.queryByRole('heading', { name: copy.title })).toBeNull();
  });

  it('says the list could not load and Retry asks again', async () => {
    mockGetSessions.mockRejectedValueOnce(new Error('offline'));
    renderIn(<SessionsList />);
    expect(await screen.findByText(copy.error)).toBeInTheDocument();
    // No answer from the API: no reference to quote.
    expect(screen.queryByText(/^Reference:/u)).toBeNull();

    mockGetSessions.mockReturnValueOnce(answer([THIS_DEVICE]));
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('Windows · Chrome')).toBeInTheDocument();
    expect(mockGetSessions).toHaveBeenCalledTimes(2);
  });

  it("a list the server refused: the server's reason and its reference, not the page's line", async () => {
    mockGetSessions.mockRejectedValueOnce({
      response: {
        status: 503,
        data: { message: 'Sessions are unavailable right now.', errorId: 'ERR-0C1D' },
      },
    });
    renderIn(<SessionsList />);

    expect(await screen.findByText('Sessions are unavailable right now.')).toBeInTheDocument();
    expect(
      screen.getByText(en.common.errorReference.replace('{id}', 'ERR-0C1D')),
    ).toBeInTheDocument();
    expect(screen.queryByText(copy.error)).toBeNull();
    expect(screen.getByRole('button', { name: en.common.retry })).toBeInTheDocument();
  });

  it('says there is nothing to show when the list is empty', async () => {
    mockGetSessions.mockReturnValue(answer([]));
    renderIn(<SessionsList />);
    expect(await screen.findByText(copy.noSessions)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: copy.title })).toBeInTheDocument();
  });

  it('marks this device, which cannot be signed out from here; every other one can', async () => {
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE, PHONE]));
    renderIn(<SessionsList />);

    const current = (await screen.findByText('Windows · Chrome')).closest('li') as HTMLElement;
    expect(within(current).getByText(copy.currentSession)).toBeInTheDocument();
    expect(within(current).getByText(/10\.0\.0\.1/)).toBeInTheDocument();
    expect(within(current).queryByRole('button')).toBeNull();

    const phone = screen.getByText('Android').closest('li') as HTMLElement;
    expect(within(phone).queryByText(copy.currentSession)).toBeNull();
    expect(within(phone).getByRole('button', { name: copy.terminate })).toBeInTheDocument();
    // No recorded activity: dated by when it started rather than left blank.
    expect(within(phone).getByText(/^Last active /)).toBeInTheDocument();
    expect(within(phone).queryByText(copy.lastActiveUnknown)).toBeNull();
  });

  it('names a device it knows nothing about, and says when it has no date', async () => {
    mockGetSessions.mockReturnValue(answer([{ sessionId: 'bare' }]));
    renderIn(<SessionsList />);
    expect(await screen.findByText(copy.unknownDevice)).toBeInTheDocument();
    expect(screen.getByText(copy.lastActiveUnknown)).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)('reads in %s', async locale => {
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE]));
    renderIn(<SessionsList />, locale);
    const sessions = MESSAGES[locale].dashboard.settings.sessions;
    expect(await screen.findByRole('heading', { name: sessions.title })).toBeInTheDocument();
    expect(screen.getByText(sessions.currentSession)).toBeInTheDocument();
  });

  it('takes the heading level of the page it sits in', async () => {
    mockGetSessions.mockReturnValue(answer([]));
    renderIn(<SessionsList titleAs='h3' />);
    expect(await screen.findByRole('heading', { level: 3, name: copy.title })).toBeInTheDocument();
  });
});

describe('signing devices out asks who it is first', () => {
  /** The list with this device and the phone, for an account signing in the way given. */
  async function listFor(
    authProvider: string | undefined,
    sessions: unknown[] = [THIS_DEVICE, PHONE],
  ) {
    mockGetProfile.mockReturnValue(profile(authProvider));
    mockGetSessions.mockReturnValue(answer(sessions));
    renderIn(<SessionsList />);
    await screen.findByText('Android');
  }

  /**
   * The form, once the profile has been read: its field labelled `label`, or
   * no field at all (`null`, a social account; an unread profile shows one).
   */
  async function formNamed(name: string, label: string | null): Promise<HTMLElement> {
    const form = screen.getByRole('form', { name });
    if (label === null) {
      await waitFor(() => expect(form.querySelector('input')).toBeNull());
    } else {
      await within(form).findByLabelText(label);
    }
    return form;
  }

  async function openForPhone(label: string | null = twoStep.passwordLabel): Promise<HTMLElement> {
    const phone = screen.getByText('Android').closest('li') as HTMLElement;
    fireEvent.click(within(phone).getByRole('button', { name: copy.terminate }));
    return formNamed(copy.confirmOne.replace('{device}', 'Android'), label);
  }

  const passwordIn = (form: HTMLElement) =>
    within(form).getByLabelText(twoStep.passwordLabel) as HTMLInputElement;

  const submit = (form: HTMLElement) =>
    fireEvent.click(within(form).getByRole('button', { name: copy.signOut }));

  it('a password account: asked inline, nothing sent without it, then the device is signed out', async () => {
    await listFor('local');
    const form = await openForPhone();

    submit(form);
    expect(await within(form).findByText(twoStep.passwordRequired)).toBeInTheDocument();
    expect(mockTerminateSession).not.toHaveBeenCalled();

    mockTerminateSession.mockResolvedValue({ data: { data: { success: true } } });
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE]));
    fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
    submit(form);

    await waitFor(() =>
      expect(mockTerminateSession).toHaveBeenCalledWith('phone', { currentPassword: 'my secret' }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(copy.terminateSuccess));
    // The list is read again, and the form is gone with the device.
    await waitFor(() => expect(screen.queryByText('Android')).toBeNull());
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('a wrong password: said under the field, the field emptied, the list not read again', async () => {
    await listFor('local');
    const form = await openForPhone();
    mockTerminateSession.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));

    fireEvent.change(passwordIn(form), { target: { value: 'wrong' } });
    submit(form);

    expect(
      await within(form).findByText(twoStep.errors.currentPasswordIncorrect),
    ).toBeInTheDocument();
    expect(passwordIn(form).value).toBe('');
    expect(passwordIn(form)).toHaveAttribute('aria-invalid', 'true');
    expect(mockGetSessions).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Android')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each(['google', 'facebook', 'apple', 'github'])(
    'a %s account: still asked to confirm, with no field, and sends no password',
    async provider => {
      await listFor(provider);
      const form = await openForPhone(null);
      expect(within(form).queryByText(twoStep.passwordOptionalHint)).toBeNull();
      mockTerminateSession.mockResolvedValue({ data: { data: { success: true } } });

      submit(form);

      await waitFor(() => expect(mockTerminateSession).toHaveBeenCalledWith('phone', {}));
    },
  );

  it('a social account that also has a password: the reply opens the field, then it is sent', async () => {
    await listFor('google');
    const form = await openForPhone(null);
    mockTerminateSession.mockRejectedValueOnce(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));

    submit(form);

    const field = (await within(form).findByLabelText(twoStep.passwordLabel)) as HTMLInputElement;
    expect(within(form).getByText(reauth.passwordNeeded)).toBeInTheDocument();
    expect(within(form).queryByText(twoStep.errors.currentPasswordIncorrect)).toBeNull();
    expect(screen.getByText('Android')).toBeInTheDocument();

    // The password is now certain: an empty try is said, not sent.
    submit(form);
    expect(await within(form).findByText(twoStep.passwordRequired)).toBeInTheDocument();
    expect(mockTerminateSession).toHaveBeenCalledTimes(1);

    mockTerminateSession.mockResolvedValue({ data: { data: { success: true } } });
    fireEvent.change(field, { target: { value: 'linked secret' } });
    submit(form);
    await waitFor(() =>
      expect(mockTerminateSession).toHaveBeenLastCalledWith('phone', {
        currentPassword: 'linked secret',
      }),
    );
  });

  it('an account stored with no provider reads as local: the field, but empty may still be sent', async () => {
    await listFor(undefined);
    const form = await openForPhone(twoStep.passwordLabel);
    expect(within(form).queryByText(twoStep.passwordOptionalHint)).toBeNull();
    mockTerminateSession.mockResolvedValue({ data: { data: { success: true } } });

    submit(form);

    await waitFor(() => expect(mockTerminateSession).toHaveBeenCalledWith('phone', {}));
    expect(within(form).queryByText(twoStep.passwordRequired)).toBeNull();
  });

  it('a profile that cannot be read: the field is optional, with the hint, and empty is sent', async () => {
    mockGetProfile.mockRejectedValue(new Error('offline'));
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE, PHONE]));
    renderIn(<SessionsList />);
    await screen.findByText('Android');
    const form = await openForPhone(twoStep.passwordOptionalLabel);
    expect(within(form).getByText(twoStep.passwordOptionalHint)).toBeInTheDocument();
    mockTerminateSession.mockResolvedValue({ data: { data: { success: true } } });

    submit(form);

    await waitFor(() => expect(mockTerminateSession).toHaveBeenCalledWith('phone', {}));
  });

  it('a sign-in too old: says so, offers to sign in again, and keeps the form', async () => {
    await listFor('google');
    const form = await openForPhone(null);
    mockTerminateSession.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));

    submit(form);

    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent(copy.errors.recentSignInRequired);
    fireEvent.click(within(alert).getByRole('button', { name: twoStep.signInAgain }));
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('form')).toBe(form);
  });

  it('a device already gone: the form closes, the list is read again, and it says why', async () => {
    await listFor('local');
    const form = await openForPhone();
    mockTerminateSession.mockRejectedValue(refusal(403, 'SESSION_NOT_FOUND'));
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE]));

    fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
    submit(form);

    expect(await screen.findByText(copy.errors.sessionGone)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Android')).toBeNull());
    expect(screen.queryByRole('form')).toBeNull();
  });

  it.each([
    [
      'no answer',
      Object.assign(new Error('Network Error'), { request: {} }),
      reauth.errors.generic,
    ],
    ['the throttle', refusal(429, 'TOO_MANY_REQUESTS'), reauth.errors.tooManyAttempts],
    ['a 429 with no code', refusal(429, ''), reauth.errors.tooManyAttempts],
    [
      'the per-account lock',
      refusal(429, 'REAUTH_TEMPORARILY_LOCKED'),
      twoStep.errors.reauthLocked,
    ],
  ])('%s: a translated sentence, never the server words', async (_label, error, sentence) => {
    await listFor('local');
    const form = await openForPhone();
    mockTerminateSession.mockRejectedValue(error);

    fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
    submit(form);

    expect(await within(form).findByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByText('Android')).toBeInTheDocument();
    expect(screen.queryByText('Server words.')).toBeNull();
    expect(passwordIn(form).value).toBe('');
  });

  it("a refusal with no code of its own: the server's words and its reference", async () => {
    await listFor('local');
    const form = await openForPhone();
    mockTerminateSession.mockRejectedValue({
      response: {
        status: 500,
        data: { code: 'INTERNAL_ERROR', message: 'Server words.', errorId: 'ERR-AB12' },
      },
    });

    fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
    submit(form);

    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent('Server words.');
    expect(alert).toHaveTextContent(en.common.errorReference.replace('{id}', 'ERR-AB12'));
    expect(alert).not.toHaveTextContent(reauth.errors.generic);
    expect(passwordIn(form).value).toBe('');
  });

  it.each([
    [
      'refused',
      () => mockTerminateSession.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT')),
    ],
    [
      'accepted',
      () => mockTerminateSession.mockResolvedValue({ data: { data: { success: true } } }),
    ],
  ])('the password is kept nowhere once the try is %s', async (_label, answerWith) => {
    await listFor('local');
    const form = await openForPhone();
    answerWith();

    fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
    submit(form);

    await waitFor(() => expect(mockTerminateSession).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        JSON.stringify(
          client
            .getMutationCache()
            .getAll()
            .map(m => m.state),
        ),
      ).not.toContain('my secret'),
    );
    expect(screen.queryByDisplayValue('my secret')).toBeNull();
  });

  it('Cancel closes the form and forgets what was typed', async () => {
    await listFor('local');
    let form = await openForPhone();
    fireEvent.change(passwordIn(form), { target: { value: 'half typed' } });
    fireEvent.click(within(form).getByRole('button', { name: twoStep.cancel }));
    expect(screen.queryByRole('form')).toBeNull();

    form = await openForPhone();
    expect(passwordIn(form).value).toBe('');
  });

  describe('"Sign out all other devices"', () => {
    it.each([
      ['only this device', [THIS_DEVICE]],
      ['no device at all', []],
    ])('is not offered with %s', async (_label, sessions) => {
      mockGetSessions.mockReturnValue(answer(sessions));
      renderIn(<SessionsList />);
      await screen.findByRole('heading', { name: copy.title });
      expect(screen.queryByRole('button', { name: copy.endOthers })).toBeNull();
    });

    it('asks for the password, signs the others out, says how many, and reads the list again', async () => {
      await listFor('local');
      fireEvent.click(screen.getByRole('button', { name: copy.endOthers }));
      const form = await formNamed(copy.confirmOthers, twoStep.passwordLabel);
      mockEndOtherSessions.mockResolvedValue({ data: { data: { endedCount: 1 } } });
      mockGetSessions.mockReturnValue(answer([THIS_DEVICE]));

      fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
      submit(form);

      await waitFor(() =>
        expect(mockEndOtherSessions).toHaveBeenCalledWith({ currentPassword: 'my secret' }),
      );
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('1 other device was signed out.'),
      );
      await waitFor(() => expect(screen.queryByText('Android')).toBeNull());
      expect(screen.queryByRole('button', { name: copy.endOthers })).toBeNull();
      expect(screen.queryByRole('form')).toBeNull();
      expect(mockTerminateSession).not.toHaveBeenCalled();
    });

    it('a wrong password ends nothing and is said under the field', async () => {
      await listFor('local');
      fireEvent.click(screen.getByRole('button', { name: copy.endOthers }));
      const form = await formNamed(copy.confirmOthers, twoStep.passwordLabel);
      mockEndOtherSessions.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));

      fireEvent.change(passwordIn(form), { target: { value: 'wrong' } });
      submit(form);

      expect(
        await within(form).findByText(twoStep.errors.currentPasswordIncorrect),
      ).toBeInTheDocument();
      expect(passwordIn(form).value).toBe('');
      expect(screen.getByText('Android')).toBeInTheDocument();
      expect(mockGetSessions).toHaveBeenCalledTimes(1);
    });

    it('a sign-in too old offers to sign in again here too', async () => {
      await listFor('apple');
      fireEvent.click(screen.getByRole('button', { name: copy.endOthers }));
      const form = await formNamed(copy.confirmOthers, null);
      mockEndOtherSessions.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));

      submit(form);

      const alert = await within(form).findByRole('alert');
      expect(mockEndOtherSessions).toHaveBeenCalledWith({});
      expect(alert).toHaveTextContent(copy.errors.recentSignInRequired);
      expect(within(alert).getByRole('button', { name: twoStep.signInAgain })).toBeInTheDocument();
    });

    it('one form at a time: opening it closes the one for a single device', async () => {
      await listFor('local');
      await openForPhone();
      fireEvent.click(screen.getByRole('button', { name: copy.endOthers }));
      expect(screen.getAllByRole('form')).toHaveLength(1);
      expect(screen.getByRole('form', { name: copy.confirmOthers })).toBeInTheDocument();
    });
  });

  describe('one sign-out at a time', () => {
    it('while one is on its way, every other sign-out waits, and only its form closes', async () => {
      await listFor('local', [THIS_DEVICE, PHONE, TABLET]);
      const form = await openForPhone();
      let finish: (value: unknown) => void = () => {};
      mockTerminateSession.mockReturnValue(new Promise(resolve => (finish = resolve)));

      fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
      submit(form);

      const tablet = screen.getByText('iPad').closest('li') as HTMLElement;
      await waitFor(() =>
        expect(within(tablet).getByRole('button', { name: copy.terminate })).toBeDisabled(),
      );
      expect(screen.getByRole('button', { name: copy.endOthers })).toBeDisabled();
      expect(within(form).getByRole('button', { name: twoStep.cancel })).toBeDisabled();

      mockGetSessions.mockReturnValue(answer([THIS_DEVICE, TABLET]));
      finish({ data: { data: { success: true } } });

      await waitFor(() => expect(screen.queryByText('Android')).toBeNull());
      await waitFor(() =>
        expect(within(tablet).getByRole('button', { name: copy.terminate })).toBeEnabled(),
      );
      expect(screen.getByRole('button', { name: copy.endOthers })).toBeEnabled();
      expect(screen.queryByRole('form')).toBeNull();
    });

    it('the buttons still wait when a refetch drops the device mid-request', async () => {
      await listFor('local', [THIS_DEVICE, PHONE, TABLET]);
      const form = await openForPhone();
      let finish: (value: unknown) => void = () => {};
      mockTerminateSession.mockReturnValue(new Promise(resolve => (finish = resolve)));
      fireEvent.change(passwordIn(form), { target: { value: 'my secret' } });
      submit(form);
      await waitFor(() => expect(mockTerminateSession).toHaveBeenCalled());

      // Another tab signed the phone out; the list is read again meanwhile.
      mockGetSessions.mockReturnValue(answer([THIS_DEVICE, TABLET]));
      await client.refetchQueries({ queryKey: ['settings', 'sessions'] });
      await waitFor(() => expect(screen.queryByText('Android')).toBeNull());

      const tablet = screen.getByText('iPad').closest('li') as HTMLElement;
      expect(within(tablet).getByRole('button', { name: copy.terminate })).toBeDisabled();

      finish({ data: { data: { success: true } } });
      await waitFor(() =>
        expect(within(tablet).getByRole('button', { name: copy.terminate })).toBeEnabled(),
      );
    });
  });

  it('the device being confirmed leaves the list on a refetch: it says it was already signed out', async () => {
    await listFor('local', [THIS_DEVICE, PHONE, TABLET]);
    await openForPhone();

    mockGetSessions.mockReturnValue(answer([THIS_DEVICE, TABLET]));
    await client.refetchQueries({ queryKey: ['settings', 'sessions'] });

    expect(await screen.findByText(copy.errors.sessionGone)).toBeInTheDocument();
    expect(screen.queryByText('Android')).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(mockTerminateSession).not.toHaveBeenCalled();

    // Opening another form is a new question: the notice goes.
    const tablet = screen.getByText('iPad').closest('li') as HTMLElement;
    fireEvent.click(within(tablet).getByRole('button', { name: copy.terminate }));
    expect(screen.queryByText(copy.errors.sessionGone)).toBeNull();
  });

  it.each(['fr', 'ar'] as const)('asks in %s', async locale => {
    mockGetProfile.mockReturnValue(profile('local'));
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE, PHONE]));
    renderIn(<SessionsList />, locale);
    const sessions = MESSAGES[locale].dashboard.settings.sessions;
    fireEvent.click(await screen.findByRole('button', { name: sessions.endOthers }));
    expect(screen.getByRole('form', { name: sessions.confirmOthers })).toBeInTheDocument();
  });
});

describe('where the sessions list is', () => {
  it('the admin security page lists the admin\'s own devices under "your account"', async () => {
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE]));
    renderIn(<AdminSecurityPage />);
    expect(await screen.findByRole('heading', { level: 3, name: copy.title })).toBeInTheDocument();
    expect(screen.getByText('Windows · Chrome')).toBeInTheDocument();
  });

  it("the merchant settings' Sessions tab still lists the devices", async () => {
    mockGetSessions.mockReturnValue(answer([THIS_DEVICE]));
    renderIn(<SettingsPage />);
    // Radix tabs switch on mouse down.
    fireEvent.mouseDown(screen.getByRole('tab', { name: en.dashboard.settings.tabs.sessions }));
    expect(await screen.findByRole('heading', { level: 2, name: copy.title })).toBeInTheDocument();
    expect(screen.getByText('Windows · Chrome')).toBeInTheDocument();
  });
});
