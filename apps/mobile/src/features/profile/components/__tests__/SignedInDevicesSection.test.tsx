/**
 * SignedInDevicesSection - the signed-in devices on the Security screen, and
 * every answer the session routes give, against the real section, hooks and
 * query client; only the HTTP service and the toast are replaced.
 *
 * Signing another device out re-authenticates (OWASP ASVS 4.0.3 3.3.4): a
 * password account types it inline first, an account without one sends at
 * once and may be asked to sign in again. The password lives only in the
 * section's state: cleared after every attempt, never in the query client.
 */

import { dehydrate, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AxiosError } from 'axios';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { showInfoToast, showSuccessToast } from '@/utils/toast';

import { sessionsService, type ActiveSession } from '../../services/sessionsService';
import { SignedInDevicesSection } from '../SignedInDevicesSection';

import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

jest.mock('../../services/sessionsService', () => ({
  sessionsService: { list: jest.fn(), signOut: jest.fn(), signOutOthers: jest.fn() },
}));
jest.mock('@/utils/toast', () => ({
  showSuccessToast: jest.fn(),
  showInfoToast: jest.fn(),
  showErrorToast: jest.fn(),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const service = jest.mocked(sessionsService);
const d = en.profile.devices;
const PASSWORD = 'Current-Pass-1';

const THIS_PHONE: ActiveSession = Object.freeze({
  sessionId: 'phone-session',
  deviceInfo: { platform: 'Android' },
  createdAt: '2026-11-01T08:00:00.000Z',
  lastActivityAt: '2026-11-11T09:30:00.000Z',
  expiresAt: '2026-12-11T09:30:00.000Z',
  isCurrentSession: true,
});
const LAPTOP: ActiveSession = Object.freeze({
  sessionId: 'laptop-session',
  deviceInfo: { platform: 'Windows', browser: 'Chrome', ipAddress: '197.0.0.10' },
  createdAt: '2026-11-02T08:00:00.000Z',
  lastActivityAt: '2026-11-10T18:05:00.000Z',
  expiresAt: '2026-12-10T18:05:00.000Z',
  isCurrentSession: false,
});
/** Recorded nothing about itself, and an unreadable last activity: falls back to its start. */
const UNKNOWN: ActiveSession = Object.freeze({
  sessionId: 'unknown-session',
  deviceInfo: {},
  createdAt: '2026-11-03T10:15:00.000Z',
  lastActivityAt: 'not a date',
  expiresAt: '2026-12-03T10:15:00.000Z',
  isCurrentSession: false,
});
const LAPTOP_LABEL = 'Windows · Chrome';

const config = { url: '/auth/terminate-session', headers: {} } as InternalAxiosRequestConfig;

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
        <SignedInDevicesSection passwordExpected={passwordExpected} onSignInAgain={onSignInAgain} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

const button = (name: string) => screen.getByRole('button', { name });
const signOutLaptop = () => screen.getByTestId(`device-sign-out-${LAPTOP.sessionId}`);
const passwordField = () => screen.getByTestId('devices-step-password');

async function listed(sessions: ActiveSession[], passwordExpected = true) {
  service.list.mockResolvedValue(sessions.map(session => ({ ...session })));
  renderSection(passwordExpected);
  await screen.findByTestId(`device-${sessions[0]?.sessionId ?? ''}`);
}

/** Opens the password step for the laptop, types the password and confirms. */
async function confirmLaptop(password = PASSWORD) {
  fireEvent.press(signOutLaptop());
  fireEvent.changeText(await screen.findByTestId('devices-step-password'), password);
  fireEvent.press(screen.getByTestId('devices-step-confirm'));
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(async () => {
  client.clear();
  await i18n.changeLanguage('en');
});

describe('the list', () => {
  it('holds a skeleton while the list loads', () => {
    service.list.mockReturnValue(new Promise(() => undefined));
    renderSection();

    // Hidden from a screen reader for its first 300 ms (useSkeletonReveal), so asked for as such.
    expect(screen.getByTestId('devices-loading', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByText(d.thisDevice)).toBeNull();
  });

  it('shows each device with its name and last activity, this one marked and first, a sign-out on every other', async () => {
    await listed([LAPTOP, UNKNOWN, THIS_PHONE]);

    const phoneRow = screen.getByTestId(`device-${THIS_PHONE.sessionId}`);
    expect(within(phoneRow).getByText('Android')).toBeTruthy();
    expect(within(phoneRow).getByText(d.thisDevice)).toBeTruthy();
    expect(within(phoneRow).queryByText(d.signOut)).toBeNull();

    const laptopRow = screen.getByTestId(`device-${LAPTOP.sessionId}`);
    expect(within(laptopRow).getByText(LAPTOP_LABEL)).toBeTruthy();
    expect(within(laptopRow).queryByText(d.thisDevice)).toBeNull();
    // 18:05 UTC is 19:05 in Tunis.
    expect(within(laptopRow).getByText('Last active Nov 10 at 19:05')).toBeTruthy();

    const unknownRow = screen.getByTestId(`device-${UNKNOWN.sessionId}`);
    expect(within(unknownRow).getByText(d.unknownDevice)).toBeTruthy();
    // No readable last activity: when it signed in (10:15 UTC, 11:15 in Tunis).
    expect(within(unknownRow).getByText('Last active Nov 3 at 11:15')).toBeTruthy();

    const rows = screen.getAllByTestId(/^device-(?!sign-out)/u).map(row => row.props['testID']);
    // This one first, then the most recently active (the laptop, Nov 10, before Nov 3).
    expect(rows).toEqual([
      `device-${THIS_PHONE.sessionId}`,
      `device-${LAPTOP.sessionId}`,
      `device-${UNKNOWN.sessionId}`,
    ]);
    expect(screen.getAllByText(d.signOut)).toHaveLength(2);
    expect(button(d.signOutOthers)).toBeTruthy();
  });

  it('only this device: no sign-out at all', async () => {
    await listed([THIS_PHONE]);

    expect(screen.queryByText(d.signOut)).toBeNull();
    expect(screen.queryByText(d.signOutOthers)).toBeNull();
  });

  it('an empty list says so', async () => {
    service.list.mockResolvedValue([]);
    renderSection();

    expect(await screen.findByTestId('devices-empty')).toHaveTextContent(d.empty);
  });

  it('says it could not load, and Retry reads it again', async () => {
    service.list.mockRejectedValueOnce(refused(500));
    renderSection();

    expect(await screen.findByText(d.loadFailed)).toBeTruthy();
    expect(screen.queryByText(d.thisDevice)).toBeNull();

    service.list.mockResolvedValueOnce([{ ...THIS_PHONE }]);
    fireEvent.press(button(en.common.retry));

    expect(await screen.findByText(d.thisDevice)).toBeTruthy();
    expect(service.list).toHaveBeenCalledTimes(2);
  });

  it('a read that fails after one that worked keeps the list, says it may be out of date, and Retry reads it again', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.list.mockRejectedValueOnce(refused(500));

    await act(async () => {
      await client.refetchQueries();
    });

    expect(await screen.findByTestId('devices-refresh-error')).toHaveTextContent(d.refreshFailed, {
      exact: false,
    });
    expect(screen.getByTestId(`device-${LAPTOP.sessionId}`)).toBeTruthy();

    service.list.mockResolvedValueOnce([{ ...THIS_PHONE }]);
    fireEvent.press(button(en.common.retry));

    await waitFor(() =>
      expect(screen.queryByTestId('devices-refresh-error')).not.toBeOnTheScreen(),
    );
    await waitFor(() =>
      expect(screen.queryByTestId(`device-${LAPTOP.sessionId}`)).not.toBeOnTheScreen(),
    );
  });

  it('offline with nothing cached: says it could not load, with Retry, not an endless skeleton', async () => {
    onlineManager.setOnline(false);
    try {
      service.list.mockResolvedValue([{ ...THIS_PHONE }]);
      renderSection();

      expect(await screen.findByText(d.loadFailed)).toBeTruthy();
      expect(screen.queryByTestId('devices-loading', { includeHiddenElements: true })).toBeNull();
      expect(service.list).not.toHaveBeenCalled();

      onlineManager.setOnline(true);
      fireEvent.press(button(en.common.retry));
      expect(await screen.findByText(d.thisDevice)).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe('signing one device out, an account with a password', () => {
  it('asks for the password inline before anything is sent', async () => {
    await listed([THIS_PHONE, LAPTOP]);

    fireEvent.press(signOutLaptop());

    expect(
      await screen.findByText(`Enter your password to sign out ${LAPTOP_LABEL}.`),
    ).toBeTruthy();
    expect(service.signOut).not.toHaveBeenCalled();
    expect(screen.getByTestId('devices-step-confirm').props['accessibilityState']?.disabled).toBe(
      true,
    );
  });

  it('success: sends the password, says so, clears it and reads the list again', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockResolvedValue(undefined);
    service.list.mockResolvedValue([{ ...THIS_PHONE }]);

    await confirmLaptop();

    await waitFor(() => expect(showSuccessToast).toHaveBeenCalled());
    await waitFor(() => expect(service.list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId(`device-${LAPTOP.sessionId}`)).not.toBeOnTheScreen(),
    );
    expect(service.signOut).toHaveBeenCalledWith(LAPTOP.sessionId, PASSWORD);
    expect(showSuccessToast).toHaveBeenCalledWith(`${LAPTOP_LABEL} was signed out.`);
    expect(screen.queryByTestId('devices-step')).toBeNull();
    expect(service.list).toHaveBeenCalledTimes(2);
  });

  it('a wrong password: says so with the field, clears it, and the device stays', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockRejectedValue(refused(400, 'CURRENT_PASSWORD_INCORRECT'));

    await confirmLaptop('wrong-password');

    expect(await screen.findByText(d.errors.passwordIncorrect)).toBeTruthy();
    expect(passwordField().props['value']).toBe('');
    expect(screen.getByTestId(`device-${LAPTOP.sessionId}`)).toBeTruthy();
    expect(service.list).toHaveBeenCalledTimes(1);
    expect(showSuccessToast).not.toHaveBeenCalled();
  });

  it('a failure: a translated message, never the server text; the password is cleared and the device stays', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockRejectedValue(refused(500, 'INTERNAL_ERROR'));

    await confirmLaptop();

    expect(await screen.findByTestId('devices-error')).toHaveTextContent(d.signOutFailed);
    expect(screen.queryByText('Server wording')).toBeNull();
    expect(passwordField().props['value']).toBe('');
    expect(screen.getByTestId(`device-${LAPTOP.sessionId}`)).toBeTruthy();
  });

  it('SESSION_NOT_FOUND: it was already gone, so it says so, reads the list again and shows no error', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockRejectedValue(refused(403, 'SESSION_NOT_FOUND'));
    service.list.mockResolvedValue([{ ...THIS_PHONE }]);

    await confirmLaptop();

    await waitFor(() => expect(service.list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId(`device-${LAPTOP.sessionId}`)).not.toBeOnTheScreen(),
    );
    expect(showInfoToast).toHaveBeenCalledWith(`${LAPTOP_LABEL} was already signed out.`);
    expect(showSuccessToast).not.toHaveBeenCalled();
    expect(screen.queryByTestId('devices-error')).toBeNull();
    expect(screen.queryByTestId('devices-step')).toBeNull();
  });

  it('REAUTH_TEMPORARILY_LOCKED: says to wait, in the box, not as a wrong password', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockRejectedValue(refused(429, 'REAUTH_TEMPORARILY_LOCKED'));

    await confirmLaptop('wrong-again');

    expect(await screen.findByTestId('devices-error')).toHaveTextContent(d.errors.locked);
    expect(screen.queryByText(d.errors.passwordIncorrect)).toBeNull();
    expect(passwordField().props['value']).toBe('');
    expect(screen.getByTestId(`device-${LAPTOP.sessionId}`)).toBeTruthy();
  });

  it("the route's own rate limit (429 TOO_MANY_REQUESTS): says to wait a few minutes", async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockRejectedValue(refused(429, 'TOO_MANY_REQUESTS'));

    await confirmLaptop();

    expect(await screen.findByTestId('devices-error')).toHaveTextContent(d.errors.tooManyRequests);
  });

  it('Cancel closes the step and drops what was typed', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    fireEvent.press(signOutLaptop());
    fireEvent.changeText(await screen.findByTestId('devices-step-password'), PASSWORD);

    fireEvent.press(button(en.common.cancel));
    fireEvent.press(signOutLaptop());

    expect((await screen.findByTestId('devices-step-password')).props['value']).toBe('');
    expect(service.signOut).not.toHaveBeenCalled();
  });
});

describe('signing one device out, an account without a password', () => {
  it('confirms first, with no password field, then sends no password', async () => {
    await listed([THIS_PHONE, LAPTOP], false);
    service.signOut.mockResolvedValue(undefined);

    fireEvent.press(signOutLaptop());

    expect(
      await screen.findByText(`Sign out ${LAPTOP_LABEL}? It will have to sign in again.`),
    ).toBeTruthy();
    expect(screen.queryByTestId('devices-step-password')).toBeNull();
    expect(service.signOut).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId('devices-step-confirm'));

    await waitFor(() => expect(service.signOut).toHaveBeenCalledWith(LAPTOP.sessionId, undefined));
    await waitFor(() => expect(showSuccessToast).toHaveBeenCalled());
  });

  it('RECENT_SIGN_IN_REQUIRED: offers to sign in again, and nothing is ended', async () => {
    await listed([THIS_PHONE, LAPTOP], false);
    service.signOut.mockRejectedValue(refused(403, 'RECENT_SIGN_IN_REQUIRED'));

    fireEvent.press(signOutLaptop());
    fireEvent.press(await screen.findByTestId('devices-step-confirm'));

    expect(await screen.findByTestId('devices-error')).toHaveTextContent(
      d.errors.recentSignInRequired,
      {
        exact: false,
      },
    );
    fireEvent.press(button(d.signInAgain));
    expect(onSignInAgain).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(`device-${LAPTOP.sessionId}`)).toBeTruthy();
  });

  it('a linked password: asks for it, then sends it', async () => {
    await listed([THIS_PHONE, LAPTOP], false);
    service.signOut.mockRejectedValueOnce(refused(400, 'CURRENT_PASSWORD_INCORRECT'));

    fireEvent.press(signOutLaptop());
    expect(screen.queryByTestId('devices-step-password')).toBeNull();
    fireEvent.press(await screen.findByTestId('devices-step-confirm'));

    expect(await screen.findByText(d.passwordNeeded)).toBeTruthy();
    service.signOut.mockResolvedValueOnce(undefined);
    fireEvent.changeText(passwordField(), PASSWORD);
    fireEvent.press(screen.getByTestId('devices-step-confirm'));

    await waitFor(() =>
      expect(service.signOut).toHaveBeenLastCalledWith(LAPTOP.sessionId, PASSWORD),
    );
  });
});

describe('signing every other device out', () => {
  it('asks for the password, sends it, says so and reads the list again', async () => {
    await listed([THIS_PHONE, LAPTOP, UNKNOWN]);
    service.signOutOthers.mockResolvedValue(2);
    service.list.mockResolvedValue([{ ...THIS_PHONE }]);

    fireEvent.press(button(d.signOutOthers));
    expect(await screen.findByText(d.confirmOthers)).toBeTruthy();
    fireEvent.changeText(passwordField(), PASSWORD);
    fireEvent.press(screen.getByTestId('devices-step-confirm'));

    await waitFor(() => expect(service.signOutOthers).toHaveBeenCalledWith(PASSWORD));
    await waitFor(() => expect(showSuccessToast).toHaveBeenCalledWith(d.othersSignedOut));
    await waitFor(() => expect(screen.queryByText(d.signOutOthers)).not.toBeOnTheScreen());
    expect(service.list).toHaveBeenCalledTimes(2);
  });

  it('none was left to end: says so', async () => {
    await listed([THIS_PHONE, LAPTOP], false);
    service.signOutOthers.mockResolvedValue(0);

    fireEvent.press(button(d.signOutOthers));
    expect(await screen.findByText(d.confirmOthersNoPassword)).toBeTruthy();
    fireEvent.press(screen.getByTestId('devices-step-confirm'));

    await waitFor(() => expect(showSuccessToast).toHaveBeenCalledWith(d.noOthersSignedOut));
    expect(service.signOutOthers).toHaveBeenCalledWith(undefined);
  });

  it('a wrong password: says so, clears it, and every device stays', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOutOthers.mockRejectedValue(refused(400, 'CURRENT_PASSWORD_INCORRECT'));

    fireEvent.press(button(d.signOutOthers));
    fireEvent.changeText(await screen.findByTestId('devices-step-password'), 'wrong-password');
    fireEvent.press(screen.getByTestId('devices-step-confirm'));

    expect(await screen.findByText(d.errors.passwordIncorrect)).toBeTruthy();
    expect(passwordField().props['value']).toBe('');
    expect(screen.getByTestId(`device-${LAPTOP.sessionId}`)).toBeTruthy();
  });

  it('without a password, RECENT_SIGN_IN_REQUIRED offers to sign in again', async () => {
    await listed([THIS_PHONE, LAPTOP], false);
    service.signOutOthers.mockRejectedValue(refused(403, 'RECENT_SIGN_IN_REQUIRED'));

    fireEvent.press(button(d.signOutOthers));
    fireEvent.press(await screen.findByTestId('devices-step-confirm'));

    expect(await screen.findByText(d.errors.recentSignInRequired)).toBeTruthy();
    expect(button(d.signInAgain)).toBeTruthy();
  });

  it('a failure says so in its own words', async () => {
    await listed([THIS_PHONE, LAPTOP], false);
    service.signOutOthers.mockRejectedValue(new Error('Network Error'));

    fireEvent.press(button(d.signOutOthers));
    fireEvent.press(await screen.findByTestId('devices-step-confirm'));

    expect(await screen.findByTestId('devices-error')).toHaveTextContent(d.signOutOthersFailed);
  });
});

describe('the password lives only in the section', () => {
  it('offline, a sign-out fails at once and nothing the client holds keeps the password', async () => {
    await listed([THIS_PHONE, LAPTOP]);
    service.signOut.mockRejectedValue(new Error('Network Error'));
    onlineManager.setOnline(false);
    try {
      await confirmLaptop();

      expect(await screen.findByTestId('devices-error')).toHaveTextContent(d.signOutFailed);
      expect(service.signOut).toHaveBeenCalledWith(LAPTOP.sessionId, PASSWORD);
      expect(JSON.stringify(dehydrate(client))).not.toContain(PASSWORD);
      expect(
        JSON.stringify(
          client
            .getMutationCache()
            .getAll()
            .map(m => m.state),
        ),
      ).not.toContain(PASSWORD);
    } finally {
      onlineManager.setOnline(true);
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

  it('renders its own copy, with no placeholder left', async () => {
    await listed([THIS_PHONE, LAPTOP, UNKNOWN]);

    expect(screen.getByText(bundle.profile.devices.title)).toBeTruthy();
    expect(screen.getByText(bundle.profile.devices.thisDevice)).toBeTruthy();
    expect(screen.getByText(bundle.profile.devices.unknownDevice)).toBeTruthy();
    expect(screen.getByText(bundle.profile.devices.signOutOthers)).toBeTruthy();
    expect(screen.queryAllByText(/\{\{/u)).toHaveLength(0);
  });
});
