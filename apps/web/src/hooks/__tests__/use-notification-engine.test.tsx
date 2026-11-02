import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { adminKeys } from '@/hooks/use-admin';
import { notificationEngineService } from '@/services/notification-engine.service';
import type { EngineCopy, EngineSettingsVersion } from '@/types/notification-engine';

import {
  useCopyPreview,
  useEngineCopy,
  useEngineSettings,
  useRollbackEngineSettings,
  useSaveEngineCopy,
  useSaveEngineSettings,
} from '../use-notification-engine';

/**
 * The cache seams of the engine admin: what a save leaves on screen before
 * its refetch lands, which other reads it marks stale (settings and wording
 * share one version counter), and which preview stays shown while the next
 * one renders.
 */

jest.mock('@/services/notification-engine.service', () => ({
  notificationEngineService: {
    getSettings: jest.fn(),
    saveSettings: jest.fn(),
    getHistory: jest.fn(),
    rollback: jest.fn(),
    getStats: jest.fn(),
    getCopy: jest.fn(),
    saveCopy: jest.fn(),
    previewExamples: jest.fn(),
    previewOffer: jest.fn(),
  },
}));

const service = notificationEngineService as jest.Mocked<typeof notificationEngineService>;
const ok = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } }) as never;
/** A request that never answers: the refetch a save starts is still in flight. */
const never = () => new Promise<never>(() => undefined);

const SETTINGS: EngineSettingsVersion = {
  version: 4,
  settings: {
    types: { favorite_back: { enabled: true } },
    quietHours: { start: '22:00', end: '08:00' },
    maxPromotionalPerDay: 3,
    peoplePerBag: 3,
    waveIntervalMinutes: 10,
    maxWaves: 3,
    settleMinutes: 2,
    minMinutesBeforePickupEnds: 30,
    scarcityMaxLeft: 5,
  },
  createdBy: 'a1',
  reason: 'r',
  createdAt: '2026-10-31T17:02:00.000Z',
  restoredFrom: null,
};

const COPY: EngineCopy = {
  version: 4,
  defaults: { en: { title: 'Back {emoji}' } },
  override: {},
  slots: [],
  limits: { title: 50, body: 120, lead: 60 },
};

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('a save leaves the saved version on screen while its refetch is in flight', () => {
  it('settings: the cache holds the returned version, and the wording and history are marked stale', async () => {
    const { qc, wrapper } = setup();
    service.getSettings.mockResolvedValueOnce(ok(SETTINGS)).mockImplementation(never);
    service.saveSettings.mockResolvedValue(
      ok({ ...SETTINGS, version: 5, settings: { ...SETTINGS.settings, maxWaves: 2 } }),
    );
    qc.setQueryData(adminKeys.engineCopy(), COPY);
    qc.setQueryData(adminKeys.engineHistory(), { versions: [] });
    const { result } = renderHook(
      () => ({ read: useEngineSettings(), save: useSaveEngineSettings() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.read.data?.version).toBe(4));

    await act(() =>
      result.current.save.mutateAsync({
        baseVersion: 4,
        reason: 'r',
        settings: { ...SETTINGS.settings, maxWaves: 2 },
      }),
    );

    // The refetch never answers: what is shown is the save's own answer.
    await waitFor(() => expect(result.current.read.data?.version).toBe(5));
    expect(result.current.read.data?.settings.maxWaves).toBe(2);
    expect(qc.getQueryState(adminKeys.engineCopy())?.isInvalidated).toBe(true);
    expect(qc.getQueryState(adminKeys.engineHistory())?.isInvalidated).toBe(true);
  });

  it('wording: the cache holds the returned wording, and the settings are marked stale', async () => {
    const { qc, wrapper } = setup();
    service.getCopy.mockResolvedValueOnce(ok(COPY)).mockImplementation(never);
    const saved: EngineCopy = { ...COPY, version: 5, override: { en: { title: 'Hi {emoji}' } } };
    service.saveCopy.mockResolvedValue(ok(saved));
    qc.setQueryData(adminKeys.engineSettings(), SETTINGS);
    const { result } = renderHook(
      () => ({ read: useEngineCopy(true), save: useSaveEngineCopy() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.read.data?.version).toBe(4));

    await act(() =>
      result.current.save.mutateAsync({
        baseVersion: 4,
        reason: 'r',
        copy: { en: { title: 'Hi {emoji}' } },
      }),
    );

    await waitFor(() => expect(result.current.read.data).toEqual(saved));
    expect(qc.getQueryState(adminKeys.engineSettings())?.isInvalidated).toBe(true);
  });

  it('restore: the settings cache holds the restored version', async () => {
    const { qc, wrapper } = setup();
    service.getSettings.mockResolvedValueOnce(ok(SETTINGS)).mockImplementation(never);
    service.rollback.mockResolvedValue(ok({ ...SETTINGS, version: 5, restoredFrom: 2 }));
    qc.setQueryData(adminKeys.engineCopy(), COPY);
    const { result } = renderHook(
      () => ({ read: useEngineSettings(), restore: useRollbackEngineSettings() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.read.data?.version).toBe(4));

    await act(() =>
      result.current.restore.mutateAsync({ version: 2, baseVersion: 4, reason: 'r' }),
    );

    await waitFor(() => expect(result.current.read.data?.version).toBe(5));
    expect(qc.getQueryState(adminKeys.engineCopy())?.isInvalidated).toBe(true);
  });

  it('a refused save writes nothing and still marks every engine read stale', async () => {
    const { qc, wrapper } = setup();
    service.getSettings.mockResolvedValueOnce(ok(SETTINGS)).mockImplementation(never);
    service.saveSettings.mockRejectedValue({
      response: { status: 409, data: { code: 'CONFLICT' } },
    });
    qc.setQueryData(adminKeys.engineCopy(), COPY);
    const { result } = renderHook(
      () => ({ read: useEngineSettings(), save: useSaveEngineSettings() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.read.data?.version).toBe(4));

    await act(async () => {
      await result.current.save
        .mutateAsync({ baseVersion: 4, reason: 'r', settings: SETTINGS.settings })
        .catch(() => undefined);
    });

    expect(result.current.read.data?.version).toBe(4);
    expect(qc.getQueryState(adminKeys.engineCopy())?.isInvalidated).toBe(true);
  });
});

describe('useCopyPreview keeps the last render only for the same source', () => {
  const EXAMPLES = { forms: [{ locale: 'en' }], violations: [] };
  const OFFER = { forms: [{ locale: 'fr' }], violations: [], sendableNow: true, reason: null };
  const ID_A = '6721f0aa11bb22cc33dd44ee';
  const ID_B = '6721f0aa11bb22cc33dd44ef';

  type Props = { copyKey: string; offerId: string | null };
  const render = (initial: Props) => {
    const { wrapper } = setup();
    return renderHook(({ copyKey, offerId }: Props) => useCopyPreview({}, copyKey, offerId, true), {
      wrapper,
      initialProps: initial,
    });
  };

  it('keeps the examples on screen while an edited draft renders', async () => {
    service.previewExamples.mockResolvedValueOnce(ok(EXAMPLES)).mockImplementation(never);
    const { result, rerender } = render({ copyKey: 'a', offerId: null });
    await waitFor(() => expect(result.current.data?.forms).toHaveLength(1));

    rerender({ copyKey: 'b', offerId: null });

    expect(result.current.isPlaceholderData).toBe(true);
    expect(result.current.data?.forms[0]?.locale).toBe('en');
  });

  it('shows no examples while a real offer loads, nor that offer while the examples load', async () => {
    service.previewExamples.mockResolvedValueOnce(ok(EXAMPLES)).mockImplementation(never);
    service.previewOffer.mockResolvedValueOnce(ok(OFFER)).mockImplementation(never);
    const { result, rerender } = render({ copyKey: 'a', offerId: null });
    await waitFor(() => expect(result.current.data).toBeDefined());

    rerender({ copyKey: 'a', offerId: ID_A });
    expect(result.current.data).toBeUndefined();
    expect(result.current.isPending).toBe(true);
    await waitFor(() => expect(result.current.data?.sendableNow).toBe(true));

    rerender({ copyKey: 'b', offerId: null });
    expect(result.current.data).toBeUndefined();
  });

  it('shows nothing of offer A while offer B loads, and keeps offer A across its own draft edits', async () => {
    service.previewOffer.mockResolvedValueOnce(ok(OFFER)).mockImplementation(never);
    const { result, rerender } = render({ copyKey: 'a', offerId: ID_A });
    await waitFor(() => expect(result.current.data).toBeDefined());

    rerender({ copyKey: 'b', offerId: ID_A });
    expect(result.current.data?.sendableNow).toBe(true);

    rerender({ copyKey: 'b', offerId: ID_B });
    expect(result.current.data).toBeUndefined();
  });

  it('sends the draft it is given to the route of its source', async () => {
    service.previewExamples.mockResolvedValue(ok(EXAMPLES));
    service.previewOffer.mockResolvedValue(ok(OFFER));
    const { wrapper } = setup();
    const draft = { en: { title: 'Hi {emoji}' } };
    const { rerender } = renderHook(
      ({ offerId }: { offerId: string | null }) => useCopyPreview(draft, 'k', offerId, true),
      { wrapper, initialProps: { offerId: null as string | null } },
    );
    await waitFor(() =>
      expect(service.previewExamples).toHaveBeenCalledWith(draft, expect.any(AbortSignal)),
    );
    rerender({ offerId: ID_A });
    await waitFor(() =>
      expect(service.previewOffer).toHaveBeenCalledWith(ID_A, draft, expect.any(AbortSignal)),
    );
  });
});
