import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { adminKeys } from '@/hooks/use-admin';
import { notificationEngineService } from '@/services/notification-engine.service';
import {
  ENGINE_LOCALES,
  ENGINE_SETTINGS,
  engineMessages,
  ok,
  refusal,
  renderEngine,
  settle,
} from '@/test-support/notification-engine-fixtures';
import type { EngineSettingsVersion } from '@/types/notification-engine';

import { EngineHistorySheet } from '../engine-history-sheet';

jest.mock('@/services/notification-engine.service', () => ({
  notificationEngineService: {
    getHistory: jest.fn(),
    rollback: jest.fn(),
  },
}));

const service = notificationEngineService as jest.Mocked<typeof notificationEngineService>;

const version = (n: number, extra: Partial<EngineSettingsVersion> = {}): EngineSettingsVersion => ({
  ...ENGINE_SETTINGS,
  version: n,
  reason: `reason ${n}`,
  ...extra,
});

const VERSIONS = [version(4), version(3, { restoredFrom: 0 }), version(2)];

beforeEach(() => {
  jest.clearAllMocks();
  service.getHistory.mockResolvedValue(ok({ versions: VERSIONS }));
});

describe.each(ENGINE_LOCALES)('EngineHistorySheet (%s)', locale => {
  const h = () => engineMessages(locale).history;
  const versionLabel = (n: number) => h().version.replace('{version}', String(n));
  /** The card of one version: the element that holds its heading and its buttons. */
  const row = (n: number) =>
    screen.getByText(versionLabel(n)).closest('div.rounded-lg') as HTMLElement;

  const renderSheet = (currentVersion = 4, onRestored = jest.fn()) => {
    const result = renderEngine(
      locale,
      <EngineHistorySheet
        open
        onOpenChange={() => undefined}
        currentVersion={currentVersion}
        onRestored={onRestored}
      />,
    );
    return { ...result, onRestored };
  };

  const startRestore = async (n: number, reasonText: string) => {
    await screen.findByText(versionLabel(n));
    fireEvent.click(within(row(n)).getByRole('button', { name: h().restore }));
    fireEvent.change(screen.getByLabelText(h().reason), { target: { value: reasonText } });
    fireEvent.click(screen.getByRole('button', { name: h().confirm.replace('{version}', '5') }));
  };

  it('shows a skeleton and no version while the list loads', async () => {
    service.getHistory.mockReturnValue(new Promise(() => undefined) as never);
    renderSheet();
    await settle();
    expect(screen.getByRole('dialog').querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText(versionLabel(4))).not.toBeInTheDocument();
  });

  it('says the list could not be read, with a retry that reads again', async () => {
    service.getHistory.mockRejectedValueOnce(new Error('Network Error'));
    renderSheet();
    expect(await screen.findByText(h().loadError.title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: h().loadError.retry }));
    expect(await screen.findByText(versionLabel(4))).toBeInTheDocument();
    expect(screen.queryByText(h().loadError.title)).not.toBeInTheDocument();
  });

  it('keeps the versions on screen when a later refresh fails, and says so in place', async () => {
    const { client } = renderSheet();
    await screen.findByText(versionLabel(4));
    service.getHistory.mockRejectedValue(new Error('Network Error'));
    await act(() => client.invalidateQueries({ queryKey: adminKeys.engineHistory() }));
    expect(await screen.findByText(h().refreshError.title)).toBeInTheDocument();
    expect(screen.queryByText(h().loadError.title)).not.toBeInTheDocument();
    expect(screen.getByText(versionLabel(2))).toBeInTheDocument();
    expect(screen.getByText(h().defaults)).toBeInTheDocument();
  });

  it('offers the code defaults only once something was saved', async () => {
    service.getHistory.mockResolvedValue(ok({ versions: [] }));
    const { unmount } = renderSheet(0);
    expect(await screen.findByText(h().empty)).toBeInTheDocument();
    expect(screen.queryByText(h().defaults)).not.toBeInTheDocument();
    unmount();

    service.getHistory.mockResolvedValue(ok({ versions: VERSIONS }));
    renderSheet(4);
    expect(await screen.findByText(h().defaults)).toBeInTheDocument();
    expect(within(row(0)).getByRole('button', { name: h().restore })).toBeInTheDocument();
  });

  it('never offers to restore the version in force', async () => {
    renderSheet(4);
    await screen.findByText(versionLabel(4));
    expect(within(row(4)).getByText(h().current)).toBeInTheDocument();
    expect(within(row(4)).queryByRole('button', { name: h().restore })).not.toBeInTheDocument();
    expect(within(row(2)).getByRole('button', { name: h().restore })).toBeInTheDocument();
  });

  it('names a version restored from the code defaults as such', async () => {
    renderSheet();
    await screen.findByText(versionLabel(3));
    expect(within(row(3)).getByText(h().restoredFromDefaults)).toBeInTheDocument();
    expect(
      within(row(3)).queryByText(h().restoredFrom.replace('{version}', '0')),
    ).not.toBeInTheDocument();
  });

  it('asks for a reason before restoring', async () => {
    renderSheet();
    await startRestore(2, '   ');
    expect(await screen.findByText(h().reasonRequired)).toBeInTheDocument();
    await settle();
    expect(service.rollback).not.toHaveBeenCalled();
  });

  it('restores on the version in force, then tells the page its draft is stale', async () => {
    service.rollback.mockResolvedValue(ok(version(5, { restoredFrom: 2 })));
    const { onRestored } = renderSheet();
    await startRestore(2, ' back to 2 ');
    await waitFor(() =>
      expect(service.rollback).toHaveBeenCalledWith(2, { baseVersion: 4, reason: 'back to 2' }),
    );
    expect(
      await screen.findByText(h().restored.replace('{from}', '2').replace('{version}', '5')),
    ).toBeInTheDocument();
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it('says the code defaults were restored when version 0 is the one restored', async () => {
    service.rollback.mockResolvedValue(ok(version(5, { restoredFrom: 0 })));
    renderSheet();
    await startRestore(0, 'reset');
    await waitFor(() =>
      expect(service.rollback).toHaveBeenCalledWith(0, { baseVersion: 4, reason: 'reset' }),
    );
    expect(
      await screen.findByText(h().restoredDefaults.replace('{version}', '5')),
    ).toBeInTheDocument();
  });

  it('drops the restore and says so when someone saved first (409), leaving the page draft alone', async () => {
    service.rollback.mockRejectedValue(refusal(409, { code: 'CONFLICT', message: 'x' }));
    const { onRestored } = renderSheet();
    await startRestore(2, 'r');
    expect(await screen.findByText(h().staleVersion)).toBeInTheDocument();
    expect(onRestored).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(h().reason)).not.toBeInTheDocument();
  });

  it('shows each translated refusal when the old version fails today’s checks', async () => {
    service.rollback.mockRejectedValue(
      refusal(400, {
        code: 'VALIDATION_FAILED',
        message: 'generic',
        errors: [
          { field: 'copy.en.title', code: 'NOTIFICATION_COPY_EMOJI', message: `${locale}: emoji` },
          {
            field: 'copy.fr.body',
            code: 'NOTIFICATION_COPY_FREE_WORD',
            message: `${locale}: free`,
          },
        ],
      }),
    );
    const { onRestored } = renderSheet();
    await startRestore(2, 'r');
    expect(await screen.findByText(h().restoreRefused)).toBeInTheDocument();
    expect(screen.getByText(`${locale}: emoji`)).toBeInTheDocument();
    expect(screen.getByText(`${locale}: free`)).toBeInTheDocument();
    expect(screen.getByLabelText(h().reason)).toHaveValue('r');
    expect(onRestored).not.toHaveBeenCalled();
  });
});
