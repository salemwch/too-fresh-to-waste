/**
 * The update flows as the app runs them, with Google Play behind a fake
 * module: a mandatory update starts Play's immediate flow by itself, once per
 * foreground, and falls back to the Store page whenever Play cannot run it; an
 * optional one downloads in the background and installs on "Restart".
 *
 * The decision table itself is `decideUpdate.test.ts`; this proves the hook
 * acts on it (which flow, how often, what a failure leaves on screen).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import React from 'react';
import { AppState, Linking, type AppStateStatus } from 'react-native';

import type { PlayInstallState, PlayUpdateInfo } from '@/native/InAppUpdate';

import { useAppUpdate } from '../useAppUpdate';

jest.mock('axios', () => {
  const actual = jest.requireActual<typeof import('axios')>('axios');
  return { ...actual, __esModule: true, default: { ...actual.default, get: jest.fn() } };
});
jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@/native/AppBuild', () => ({
  appBuild: { versionName: '1.0.0', versionCode: 39, os: 'android' },
}));

const mockPlay = {
  info: jest.fn<Promise<PlayUpdateInfo>, []>(),
  start: jest.fn<Promise<string>, ['immediate' | 'flexible']>(),
  complete: jest.fn<Promise<void>, []>(),
  installListener: null as ((state: PlayInstallState) => void) | null,
};
jest.mock('@/native/InAppUpdate', () => ({
  isInAppUpdateSupported: true,
  getPlayUpdateInfo: () => mockPlay.info(),
  startPlayUpdate: (type: 'immediate' | 'flexible') => mockPlay.start(type),
  completePlayUpdate: () => mockPlay.complete(),
  onPlayInstallState: (listener: (state: PlayInstallState) => void) => {
    mockPlay.installListener = listener;
    return () => {
      mockPlay.installListener = null;
    };
  },
}));

const mockGet = axios.get as jest.Mock;
const STORE = 'https://play.google.com/store/apps/details?id=com.toofreshtowaste.app';

const playInfo = (overrides: Partial<PlayUpdateInfo> = {}): PlayUpdateInfo => ({
  availability: 'available',
  installStatus: 'unknown',
  availableVersionCode: 45,
  immediateAllowed: true,
  flexibleAllowed: true,
  stalenessDays: 2,
  ...overrides,
});

const policy = (minVersionCode: number, updateUrl = STORE) =>
  mockGet.mockResolvedValue({ data: { data: { minVersionCode, updateUrl } } });

let appStateListener: ((state: AppStateStatus) => void) | null = null;
let openURL: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockPlay.installListener = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    appStateListener = listener as (state: AppStateStatus) => void;
    return { remove: () => (appStateListener = null) } as never;
  });
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  mockPlay.complete.mockResolvedValue(undefined);
});

function render() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useAppUpdate(), { wrapper });
}

/** Lets the Play and policy promises a test left running settle inside act. */
afterEach(async () => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
});

/** The app comes back to the foreground; Play's answer lands inside act. */
const foreground = () =>
  act(async () => {
    appStateListener?.('active');
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });

describe('a build below the minimum (39 < 40)', () => {
  beforeEach(() => policy(40));

  it('starts Play immediate update by itself, once, and holds the blocking screen', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    mockPlay.start.mockResolvedValue('canceled');
    const { result } = render();

    await waitFor(() =>
      expect(result.current.decision).toEqual({ kind: 'mandatory', via: 'immediate' }),
    );
    await waitFor(() => expect(mockPlay.start).toHaveBeenCalledWith('immediate'));
    // The user backed out: the screen stays mandatory, and nothing restarts by itself.
    await waitFor(() => expect(mockPlay.info).toHaveBeenCalledTimes(2));
    expect(mockPlay.start).toHaveBeenCalledTimes(1);
    expect(result.current.decision.kind).toBe('mandatory');
    expect(result.current.bannerVisible).toBe(false);
  });

  it('its button starts the immediate flow again', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    mockPlay.start.mockResolvedValue('canceled');
    const { result } = render();
    await waitFor(() => expect(mockPlay.start).toHaveBeenCalledTimes(1));

    act(() => result.current.startUpdate());

    await waitFor(() => expect(mockPlay.start).toHaveBeenCalledTimes(2));
    expect(mockPlay.start).toHaveBeenLastCalledWith('immediate');
    expect(openURL).not.toHaveBeenCalled();
  });

  it('coming back to the foreground starts it once more (a stalled update resumes)', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    mockPlay.start.mockResolvedValue('canceled');
    render();
    await waitFor(() => expect(mockPlay.start).toHaveBeenCalledTimes(1));

    mockPlay.info.mockResolvedValue(
      playInfo({ availability: 'in_progress', immediateAllowed: false }),
    );
    await foreground();

    await waitFor(() => expect(mockPlay.start).toHaveBeenCalledTimes(2));
  });

  it.each([
    [
      'not installed from Play (ERROR_APP_NOT_OWNED)',
      () => mockPlay.info.mockRejectedValue(new Error('ERROR_APP_NOT_OWNED')),
    ],
    [
      'Play has no update for this user yet',
      () => mockPlay.info.mockResolvedValue(playInfo({ availability: 'not_available' })),
    ],
    [
      'Play will not run the immediate flow',
      () => mockPlay.info.mockResolvedValue(playInfo({ immediateAllowed: false })),
    ],
  ])('%s: the Store page, never a Play flow', async (_, arrange) => {
    arrange();
    const { result } = render();

    await waitFor(() =>
      expect(result.current.decision).toEqual({ kind: 'mandatory', via: 'store' }),
    );
    act(() => result.current.startUpdate());

    expect(openURL).toHaveBeenCalledWith(STORE);
    expect(mockPlay.start).not.toHaveBeenCalled();
  });

  it('an immediate flow that cannot start leaves the Store as the way out', async () => {
    mockPlay.info
      .mockResolvedValueOnce(playInfo())
      .mockRejectedValue(new Error('ERROR_INTERNAL_ERROR'));
    mockPlay.start.mockRejectedValue(new Error('NO_ACTIVITY'));
    const { result } = render();

    await waitFor(() =>
      expect(result.current.decision).toEqual({ kind: 'mandatory', via: 'store' }),
    );
  });

  it('a Store URL that is not https (http here) is replaced by the Play listing', async () => {
    policy(40, 'http://example.com/update');
    mockPlay.info.mockRejectedValue(new Error('ERROR_APP_NOT_OWNED'));
    const { result } = render();
    await waitFor(() => expect(result.current.decision.kind).toBe('mandatory'));

    act(() => result.current.startUpdate());

    expect(openURL).toHaveBeenCalledWith(STORE);
  });
});

describe('a current build (minimum 30) with a newer one on Play', () => {
  beforeEach(() => policy(30));

  it('offers it; Update downloads in the background; Restart installs it', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    mockPlay.start.mockResolvedValue('accepted');
    const { result } = render();

    await waitFor(() => expect(result.current.decision.kind).toBe('optional'));
    expect(result.current.bannerVisible).toBe(true);
    expect(mockPlay.start).not.toHaveBeenCalled();

    act(() => result.current.startUpdate());
    await waitFor(() => expect(mockPlay.start).toHaveBeenCalledWith('flexible'));

    act(() =>
      mockPlay.installListener?.({
        status: 'downloading',
        bytesDownloaded: 1,
        totalBytesToDownload: 9,
      }),
    );
    await waitFor(() => expect(result.current.decision.kind).toBe('downloading'));

    act(() =>
      mockPlay.installListener?.({
        status: 'downloaded',
        bytesDownloaded: 9,
        totalBytesToDownload: 9,
      }),
    );
    await waitFor(() => expect(result.current.decision.kind).toBe('ready'));

    act(() => result.current.installUpdate());
    expect(mockPlay.complete).toHaveBeenCalledTimes(1);
  });

  it('a dismissed offer stays hidden, but a finished download shows again', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    const { result } = render();
    await waitFor(() => expect(result.current.bannerVisible).toBe(true));

    act(() => result.current.dismissBanner());
    expect(result.current.bannerVisible).toBe(false);

    act(() =>
      mockPlay.installListener?.({
        status: 'downloaded',
        bytesDownloaded: 9,
        totalBytesToDownload: 9,
      }),
    );
    await waitFor(() => expect(result.current.decision.kind).toBe('ready'));
    expect(result.current.bannerVisible).toBe(true);
  });

  it('a flexible flow Play will not start sends the user to the Store', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    mockPlay.start.mockRejectedValue(new Error('UPDATE_TYPE_NOT_ALLOWED'));
    const { result } = render();
    await waitFor(() => expect(result.current.decision.kind).toBe('optional'));

    act(() => result.current.startUpdate());

    await waitFor(() => expect(openURL).toHaveBeenCalledWith(STORE));
  });

  it('never starts a flow by itself for an optional update', async () => {
    mockPlay.info.mockResolvedValue(playInfo());
    render();
    await foreground();
    await waitFor(() => expect(mockPlay.info).toHaveBeenCalledTimes(2));
    expect(mockPlay.start).not.toHaveBeenCalled();
  });
});

// Last on purpose: the 426 flag never resets inside a process (a build cannot
// become newer while it runs), so every test after this one would be refused.
describe('the API refuses a request with 426', () => {
  it('blocks even when the minimum could not be read', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));
    mockPlay.info.mockRejectedValue(new Error('ERROR_APP_NOT_OWNED'));
    const { noteUpdateRequired } =
      jest.requireActual<typeof import('../updateRequiredSignal')>('../updateRequiredSignal');
    const { result } = render();
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(result.current.decision.kind).toBe('none');

    const config = { headers: {} } as InternalAxiosRequestConfig;
    const response = {
      status: 426,
      statusText: '',
      data: { code: 'APP_UPDATE_REQUIRED' },
      headers: {},
      config,
    } as AxiosResponse;
    act(() => noteUpdateRequired(new AxiosError('426', 'ERR_BAD_REQUEST', config, null, response)));

    await waitFor(() =>
      expect(result.current.decision).toEqual({ kind: 'mandatory', via: 'store' }),
    );
  });
});
