/**
 * The code step of a sign-in for an account with two-step verification on.
 * The session exists only once the API accepts the code; a wrong code can be
 * corrected, a spent or expired challenge sends the user back to sign in.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { MfaCodeForm } from '../mfa-code-form';

const mockVerifyMfa = jest.fn();
const mockAnnounceSession = jest.fn();

jest.mock('@/services/auth.service', () => ({
  authService: { verifyMfa: (dto: unknown) => mockVerifyMfa(dto) },
}));
jest.mock('@/lib/session-channel', () => ({
  announceSession: (signal: unknown) => mockAnnounceSession(signal),
}));

const ORIGIN = 'http://localhost';
/** jsdom cannot navigate, so the hard navigation is recorded here. */
let navigatedTo: string | null = null;
const originalLocation = window.location;

const onRestart = jest.fn();
const a = en.auth;

function renderStep(locale: 'en' | 'ar' = 'en') {
  return render(
    <NextIntlClientProvider locale={locale} messages={locale === 'ar' ? ar : en}>
      <MfaCodeForm mfaToken='challenge-1' onRestart={onRestart} />
    </NextIntlClientProvider>,
  );
}

const field = (label: string = a.mfaCodeLabel) => screen.getByLabelText(new RegExp(label));
const type = (value: string, label?: string) =>
  fireEvent.change(field(label), { target: { value } });
const verify = () => fireEvent.click(screen.getByRole('button', { name: a.mfaVerify }));
const signedIn = (role: string) => ({ data: { data: { success: true, user: { role } } } });
const refusal = (status: number, code: string, message: string) => ({
  response: { status, data: { code, message } },
});

beforeEach(() => {
  mockVerifyMfa.mockReset();
  mockAnnounceSession.mockReset();
  onRestart.mockReset();
  navigatedTo = null;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: ORIGIN,
      search: '',
      get href() {
        return `${ORIGIN}/en/login`;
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

it('takes focus, so the user can type the code at once', () => {
  renderStep();
  expect(field()).toHaveFocus();
  expect(field()).toHaveAttribute('autocomplete', 'one-time-code');
  expect(field()).toHaveAttribute('inputmode', 'numeric');
});

it('an accepted code signs in: the challenge and the code go to the API, then the dashboard', async () => {
  mockVerifyMfa.mockResolvedValue(signedIn('admin'));
  renderStep();
  type('123 456');
  verify();

  await waitFor(() => expect(navigatedTo).toBe('/en/admin/dashboard'));
  expect(mockVerifyMfa).toHaveBeenCalledWith({ mfaToken: 'challenge-1', code: '123456' });
  expect(mockAnnounceSession).toHaveBeenCalledWith({ type: 'started' });
  // Still sending until the page unloads, so the code cannot be sent twice.
  expect(screen.getByRole('button', { name: a.mfaVerify })).toBeDisabled();
  expect(onRestart).not.toHaveBeenCalled();
});

it.each([
  ['five digits', '12345'],
  ['letters', 'abcdef'],
  ['nothing', ''],
])('%s is not sent: the field says what it needs', async (_label, value) => {
  renderStep();
  type(value);
  verify();

  expect(await screen.findByText(a.mfaCodeFormat)).toBeInTheDocument();
  expect(field()).toHaveAttribute('aria-invalid', 'true');
  expect(field()).toHaveAttribute('aria-describedby', 'mfa-code-error');
  await waitFor(() => expect(field()).toHaveFocus());
  expect(mockVerifyMfa).not.toHaveBeenCalled();
});

it('a backup code is accepted as typed: lower case and a dash are normalised', async () => {
  mockVerifyMfa.mockResolvedValue(signedIn('merchant'));
  renderStep();
  fireEvent.click(screen.getByRole('button', { name: a.mfaUseBackup }));
  expect(screen.getByText(a.mfaBackupDescription)).toBeInTheDocument();
  expect(field(a.mfaBackupLabel)).toHaveAttribute('inputmode', 'text');

  type('abcd-1234', a.mfaBackupLabel);
  verify();

  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
  expect(mockVerifyMfa).toHaveBeenCalledWith({ mfaToken: 'challenge-1', code: 'ABCD1234' });
});

it('a six-digit code is not a backup code', async () => {
  renderStep();
  fireEvent.click(screen.getByRole('button', { name: a.mfaUseBackup }));
  type('123456', a.mfaBackupLabel);
  verify();
  expect(await screen.findByText(a.mfaBackupFormat)).toBeInTheDocument();
  expect(mockVerifyMfa).not.toHaveBeenCalled();
});

it('a wrong code stays on the step with the reason, and the corrected code goes with the same challenge', async () => {
  mockVerifyMfa
    .mockRejectedValueOnce(refusal(400, 'VERIFICATION_CODE_INVALID', 'The code is incorrect.'))
    .mockResolvedValueOnce(signedIn('merchant'));
  renderStep();
  type('111111');
  verify();

  expect(await screen.findByText('The code is incorrect.')).toBeInTheDocument();
  expect(field()).toHaveAttribute('aria-invalid', 'true');
  await waitFor(() => expect(field()).toHaveFocus());
  expect(onRestart).not.toHaveBeenCalled();
  expect(navigatedTo).toBeNull();
  expect(mockAnnounceSession).not.toHaveBeenCalled();

  type('222222');
  verify();
  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
  expect(mockVerifyMfa).toHaveBeenLastCalledWith({ mfaToken: 'challenge-1', code: '222222' });
});

it('an expired, used or locked challenge goes back to sign in with the reason', async () => {
  mockVerifyMfa.mockRejectedValue(
    refusal(400, 'VERIFICATION_SESSION_EXPIRED', 'Your verification session has expired.'),
  );
  renderStep();
  type('123456');
  verify();

  await waitFor(() =>
    expect(onRestart).toHaveBeenCalledWith({
      message: 'Your verification session has expired.',
      reference: null,
    }),
  );
  expect(navigatedTo).toBeNull();
  expect(mockAnnounceSession).not.toHaveBeenCalled();
});

it('an expired challenge with no message still explains itself', async () => {
  mockVerifyMfa.mockRejectedValue({
    response: { status: 400, data: { code: 'VERIFICATION_SESSION_EXPIRED' } },
  });
  renderStep();
  type('123456');
  verify();
  await waitFor(() =>
    expect(onRestart).toHaveBeenCalledWith({ message: a.mfaExpired, reference: null }),
  );
});

it('too many tries: the throttle message is shown and the step stays', async () => {
  mockVerifyMfa.mockRejectedValue(refusal(429, 'TOO_MANY_REQUESTS', 'Too many attempts.'));
  renderStep();
  type('123456');
  verify();
  expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts.');
  expect(onRestart).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: a.mfaVerify })).toBeEnabled();
});

it('a server failure shows our own sentence, never the raw exception text', async () => {
  mockVerifyMfa.mockRejectedValue(refusal(500, 'INTERNAL_ERROR', 'TypeError: x is undefined'));
  renderStep();
  type('123456');
  verify();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(a.mfaFailed);
  expect(alert).not.toHaveTextContent('TypeError');
});

it('with no network, says so in the page language', async () => {
  mockVerifyMfa.mockRejectedValue(new Error('Network Error'));
  renderStep('ar');
  type('123456', ar.auth.mfaCodeLabel);
  fireEvent.click(screen.getByRole('button', { name: ar.auth.mfaVerify }));
  expect(await screen.findByRole('alert')).toHaveTextContent(ar.auth.networkError);
});

it('in Arabic the field explains its format in Arabic, and the code is written left to right', async () => {
  renderStep('ar');
  expect(field(ar.auth.mfaCodeLabel)).toHaveAttribute('dir', 'ltr');
  type('12', ar.auth.mfaCodeLabel);
  fireEvent.click(screen.getByRole('button', { name: ar.auth.mfaVerify }));
  expect(await screen.findByText(ar.auth.mfaCodeFormat)).toBeInTheDocument();
});

it('"Back to sign in" leaves the step with no message', () => {
  renderStep();
  fireEvent.click(screen.getByRole('button', { name: a.mfaBackToLogin }));
  expect(onRestart).toHaveBeenCalledWith();
  expect(mockVerifyMfa).not.toHaveBeenCalled();
});

it('Arabic-Indic digits from an Arabic keyboard are sent as the code they stand for', async () => {
  mockVerifyMfa.mockResolvedValue(signedIn('merchant'));
  renderStep('ar');
  type('١٢٣ ٤٥٦', ar.auth.mfaCodeLabel);
  fireEvent.click(screen.getByRole('button', { name: ar.auth.mfaVerify }));
  await waitFor(() => expect(navigatedTo).toBe('/ar/merchant/dashboard'));
  expect(mockVerifyMfa).toHaveBeenCalledWith({ mfaToken: 'challenge-1', code: '123456' });
});

it('a backup code typed with extended Arabic-Indic digits is read as ASCII', async () => {
  mockVerifyMfa.mockResolvedValue(signedIn('merchant'));
  renderStep();
  fireEvent.click(screen.getByRole('button', { name: a.mfaUseBackup }));
  type('abcd-۱۲۳۴', a.mfaBackupLabel);
  verify();
  await waitFor(() => expect(navigatedTo).toBe('/en/merchant/dashboard'));
  expect(mockVerifyMfa).toHaveBeenCalledWith({ mfaToken: 'challenge-1', code: 'ABCD1234' });
});

it.each([
  ['en', en.auth.mfaNoLongerOn],
  ['ar', ar.auth.mfaNoLongerOn],
] as const)(
  'two-step turned off since the code was asked (%s): back to sign in with our own sentence',
  async (locale, copy) => {
    mockVerifyMfa.mockRejectedValue(
      refusal(400, 'MFA_NOT_ENABLED', 'Two-step verification is not turned on for this account.'),
    );
    renderStep(locale);
    type('123456', locale === 'ar' ? ar.auth.mfaCodeLabel : a.mfaCodeLabel);
    fireEvent.click(
      screen.getByRole('button', { name: locale === 'ar' ? ar.auth.mfaVerify : a.mfaVerify }),
    );
    await waitFor(() => expect(onRestart).toHaveBeenCalledWith({ message: copy, reference: null }));
    expect(copy).toEqual(expect.any(String));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(navigatedTo).toBeNull();
  },
);
