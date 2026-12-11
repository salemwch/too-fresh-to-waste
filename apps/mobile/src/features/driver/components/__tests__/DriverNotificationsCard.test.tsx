/**
 * The driver's notification switches on the Earnings screen, over the real
 * preferences service and query cache (only the HTTP client is a fake):
 *
 * - waiting: the rows skeleton; failed: a translated message and Retry;
 * - ready: master push and "New jobs near me", as stored (a category never
 *   stored reads as on);
 * - "New jobs near me" sends only `driver_jobs.push`, moves at once, and is
 *   disabled while it saves;
 * - a failed save goes back and says so;
 * - push off: the job switch shows off and cannot move;
 * - en / fr / ar copy.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

const mockGet = jest.fn();
const mockPatch = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    patch: (...a: unknown[]) => mockPatch(...a),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

const mockShowErrorToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showErrorToast: (...a: unknown[]) => mockShowErrorToast(...a),
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import type { NotificationPreferences } from '@/features/profile/services/notificationPreferencesService';

import { DriverNotificationsCard } from '../DriverNotificationsCard';

const reply = (data: unknown) => ({ data: { data } });

const PREFS: NotificationPreferences = {
  globalPushEnabled: true,
  globalEmailEnabled: true,
  channels: { driver_jobs: { push: true, email: false, sms: false } },
};

let client: QueryClient;

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeProvider>
  );
}

async function settle(check: () => void, tries = 30): Promise<void> {
  for (let i = 0; ; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    try {
      check();
      return;
    } catch (error) {
      if (i >= tries) throw error;
    }
  }
}

const jobs = () => screen.getByTestId('driver-jobs-switch');
const push = () => screen.getByTestId('driver-push-switch');

/** A promise the test settles by hand, to hold a save in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  jest.clearAllMocks();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mockGet.mockResolvedValue(reply(PREFS));
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

afterEach(() => {
  client.clear();
});

it('shows the rows skeleton while the preferences load', () => {
  mockGet.mockReturnValue(new Promise(() => undefined));

  render(<DriverNotificationsCard />, { wrapper });

  // Hidden from a screen reader for its first 300 ms (useSkeletonReveal).
  const hidden = { includeHiddenElements: true };
  expect(screen.getByTestId('settings-notifications-skeleton', hidden)).toBeTruthy();
  expect(screen.getAllByTestId('settings-notifications-skeleton-row', hidden)).toHaveLength(2);
  expect(screen.queryByTestId('driver-jobs-switch')).toBeNull();
});

it('a failed read says so with Retry, and Retry reads again', async () => {
  mockGet.mockRejectedValueOnce(new Error('offline'));

  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(screen.getByTestId('driver-notifications-error')).toBeTruthy());
  expect(screen.getByText(en.settings.notificationsLoadFailed)).toBeTruthy();

  fireEvent.press(screen.getByTestId('driver-notifications-retry'));

  await settle(() => expect(jobs().props['value']).toBe(true));
  expect(mockGet).toHaveBeenCalledTimes(2);
});

it('shows both switches as stored', async () => {
  mockGet.mockResolvedValue(
    reply({ ...PREFS, channels: { driver_jobs: { push: false, email: false, sms: false } } }),
  );

  render(<DriverNotificationsCard />, { wrapper });

  await settle(() => expect(jobs().props['value']).toBe(false));
  expect(push().props['value']).toBe(true);
  expect(jobs().props['disabled']).toBe(false);
});

it('a category never stored reads as on (its default)', async () => {
  mockGet.mockResolvedValue(reply({ ...PREFS, channels: {} }));

  render(<DriverNotificationsCard />, { wrapper });

  await settle(() => expect(jobs().props['value']).toBe(true));
});

it('turning job alerts off sends the entry as shown, moves at once, and holds while saving', async () => {
  const save = deferred<unknown>();
  mockPatch.mockReturnValue(save.promise);
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);

  await settle(() => expect(jobs().props['value']).toBe(false));
  expect(jobs().props['disabled']).toBe(true);
  expect(mockPatch).toHaveBeenCalledWith('/notifications/preferences', {
    channels: { driver_jobs: { push: false, email: false, sms: false } },
  });

  await act(async () => {
    save.resolve(
      reply({ ...PREFS, channels: { driver_jobs: { push: false, email: false, sms: false } } }),
    );
  });

  await settle(() => expect(jobs().props['disabled']).toBe(false));
  expect(jobs().props['value']).toBe(false);
  expect(mockShowErrorToast).not.toHaveBeenCalled();
});

it('a failed save goes back and says so', async () => {
  mockPatch.mockRejectedValue(new Error('500'));
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);

  await settle(() => expect(mockShowErrorToast).toHaveBeenCalledWith(en.settings.pushUpdateFailed));
  expect(jobs().props['value']).toBe(true);
  expect(jobs().props['disabled']).toBe(false);
});

it('a failed save from a category never stored goes back to on', async () => {
  mockGet.mockResolvedValue(reply({ ...PREFS, channels: {} }));
  mockPatch.mockRejectedValue(new Error('500'));
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);

  await settle(() => expect(mockShowErrorToast).toHaveBeenCalled());
  expect(jobs().props['value']).toBe(true);
});

it('a failed save does not undo a newer answer the cache took meanwhile', async () => {
  const save = deferred<unknown>();
  mockPatch.mockReturnValue(save.promise);
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);
  await settle(() => expect(jobs().props['value']).toBe(false));
  // A read that landed while the save ran: job alerts on, email on.
  const newer = { ...PREFS, channels: { driver_jobs: { push: true, email: true, sms: false } } };
  act(() => {
    client.setQueryData(['notifications', 'preferences'], newer);
  });
  await act(async () => {
    save.reject(new Error('500'));
  });

  await settle(() => expect(mockShowErrorToast).toHaveBeenCalled());
  expect(client.getQueryData(['notifications', 'preferences'])).toEqual(newer);
});

it('a save that answers after sign-out cleared the cache writes nothing back', async () => {
  const save = deferred<unknown>();
  mockPatch.mockReturnValue(save.promise);
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);
  await settle(() => expect(mockPatch).toHaveBeenCalled());
  // The mounted card refetches once its query is removed; that read never
  // answers, so only a write-back by the save could fill the cache (under a
  // loaded suite the refetch used to land first and fail this test).
  mockGet.mockReturnValue(new Promise(() => {}));
  act(() => {
    client.removeQueries({ queryKey: ['notifications', 'preferences'] });
  });
  await act(async () => {
    save.resolve(reply(PREFS));
  });

  expect(client.getQueryData(['notifications', 'preferences'])).toBeUndefined();
});

it('both switches hold while either one saves', async () => {
  const save = deferred<unknown>();
  mockPatch.mockReturnValue(save.promise);
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);

  await settle(() => expect(push().props['disabled']).toBe(true));
  expect(jobs().props['disabled']).toBe(true);
  await act(async () => {
    save.resolve(reply(PREFS));
  });
  await settle(() => expect(push().props['disabled']).toBe(false));
});

it("a save answered for another account is not written into this one's preferences", async () => {
  const mine = { ...PREFS, userId: 'b' };
  mockGet.mockResolvedValue(reply(mine));
  const save = deferred<unknown>();
  mockPatch.mockReturnValue(save.promise);
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(jobs(), 'valueChange', false);
  await settle(() => expect(mockPatch).toHaveBeenCalled());
  // Signed out and back in as someone else while the save ran.
  act(() => {
    client.setQueryData(['notifications', 'preferences'], mine);
  });
  await act(async () => {
    save.resolve(reply({ ...PREFS, userId: 'a', globalPushEnabled: false }));
  });

  expect(client.getQueryData(['notifications', 'preferences'])).toEqual(mine);
});

it('push off: the job switch shows off and cannot move', async () => {
  mockGet.mockResolvedValue(reply({ ...PREFS, globalPushEnabled: false }));

  render(<DriverNotificationsCard />, { wrapper });

  await settle(() => expect(push().props['value']).toBe(false));
  expect(jobs().props['value']).toBe(false);
  expect(jobs().props['disabled']).toBe(true);
});

it('turning push off takes the job switch with it at once', async () => {
  mockPatch.mockReturnValue(new Promise(() => undefined));
  render(<DriverNotificationsCard />, { wrapper });
  await settle(() => expect(jobs().props['value']).toBe(true));

  fireEvent(push(), 'valueChange', false);

  await settle(() => expect(jobs().props['value']).toBe(false));
  expect(jobs().props['disabled']).toBe(true);
  expect(mockPatch).toHaveBeenCalledWith('/notifications/preferences', {
    globalPushEnabled: false,
  });
});

it.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('reads in %s', async (language, copy) => {
  await act(async () => {
    await i18n.changeLanguage(language);
  });

  render(<DriverNotificationsCard />, { wrapper });

  await settle(() => expect(screen.getByText(copy.driver.jobAlertsTitle)).toBeTruthy());
  expect(screen.getByText(copy.driver.jobAlertsDescription)).toBeTruthy();
  expect(screen.getByText(copy.settings.notifications)).toBeTruthy();
});
