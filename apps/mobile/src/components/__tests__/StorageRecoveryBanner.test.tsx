/**
 * The recovery banner: shown only in recovery, never blocking, and reset only
 * after the user confirms what is lost.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, AppState } from 'react-native';
import Toast from 'react-native-toast-message';

import en from '@/i18n/locales/en.json';

import { ThemeProvider } from '@/design-system/providers';
import { installTestStorage, READY_HEALTH, recoveryHealth } from '@/test-utils/storageFixtures';

import { StorageRecoveryBanner } from '../StorageRecoveryBanner';

import type { RecoveryReason, StorageHealth } from '@/storage/bootstrap';

const mockRetry = jest.fn<Promise<StorageHealth>, []>();
const mockReset = jest.fn<Promise<StorageHealth>, []>();
const mockFlush = jest.fn(async () => undefined);

jest.mock('@/storage/recovery', () => ({
  retryStorage: () => mockRetry(),
  resetSavedData: () => mockReset(),
}));
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: { flush: () => mockFlush() },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));
// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

function setHealth(health: StorageHealth): void {
  act(() => {
    installTestStorage(health);
  });
}

const recovery = (reason: RecoveryReason): StorageHealth => recoveryHealth(reason);

function renderBanner() {
  return render(
    <ThemeProvider>
      <StorageRecoveryBanner />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  setHealth({ status: 'ready' });
});

describe('StorageRecoveryBanner', () => {
  it('renders nothing while storage is healthy', () => {
    renderBanner();

    expect(screen.queryByText('Your saved data is locked')).toBeNull();
  });

  it('appears when storage enters recovery', () => {
    setHealth(recovery('key-missing'));
    renderBanner();

    expect(screen.getByText('Your saved data is locked')).toBeTruthy();
  });

  it('can be hidden, so it never blocks the app', () => {
    setHealth(recovery('key-missing'));
    renderBanner();

    fireEvent.press(screen.getByLabelText('Hide the locked data message'));

    expect(screen.queryByText('Details')).toBeNull();
  });

  it('explains a keystore outage differently from a lost key', () => {
    setHealth(recovery('secure-storage-unavailable'));
    renderBanner();
    fireEvent.press(screen.getByText('Details'));

    expect(screen.getByText(/could not reach this device's secure storage/)).toBeTruthy();
  });

  it('flushes the queue and closes when a retry unlocks storage', async () => {
    setHealth(recovery('secure-storage-unavailable'));
    mockRetry.mockImplementation(async () => {
      installTestStorage(READY_HEALTH);
      return { status: 'ready' };
    });
    renderBanner();
    fireEvent.press(screen.getByText('Details'));

    await act(async () => {
      fireEvent.press(screen.getByText('Try again'));
    });

    expect(mockRetry).toHaveBeenCalledTimes(1);
    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Your saved data is locked')).toBeNull();
    // DESIGN.md §13.10: a success toast stays 4 s.
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'success',
        text1: en.storageRecovery.unlocked,
        visibilityTime: 4000,
      }),
    );
  });

  it('does not flush when a retry is still locked', async () => {
    setHealth(recovery('key-missing'));
    mockRetry.mockResolvedValue(recovery('key-missing'));
    renderBanner();
    fireEvent.press(screen.getByText('Details'));

    await act(async () => {
      fireEvent.press(screen.getByText('Try again'));
    });

    expect(mockFlush).not.toHaveBeenCalled();
  });

  it('resets only after the user confirms in the dialog', async () => {
    setHealth(recovery('key-missing'));
    mockReset.mockResolvedValue({ status: 'ready' });
    const alert = jest.spyOn(Alert, 'alert');
    renderBanner();
    fireEvent.press(screen.getByText('Details'));

    fireEvent.press(screen.getByText('Reset saved data'));

    expect(mockReset).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]?.[2] ?? [];
    const cancel = buttons.find(b => b.style === 'cancel');
    const confirm = buttons.find(b => b.style === 'destructive');
    expect(cancel).toBeDefined();

    await act(async () => {
      confirm?.onPress?.();
    });

    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'success',
        text1: en.storageRecovery.resetDone,
        visibilityTime: 4000,
      }),
    );
  });

  it('says it is still locked, and keeps the sheet open, when a retry throws', async () => {
    setHealth(recovery('key-missing'));
    mockRetry.mockRejectedValue(new Error('boom'));
    renderBanner();
    fireEvent.press(screen.getByText('Details'));

    await act(async () => {
      fireEvent.press(screen.getByText('Try again'));
    });

    expect(Toast.show).toHaveBeenCalledWith(
      // An error stays until it is closed (DESIGN.md §13.10).
      expect.objectContaining({
        type: 'error',
        text1: en.storageRecovery.retryFailed,
        autoHide: false,
      }),
    );
    expect(mockFlush).not.toHaveBeenCalled();
    expect(screen.getByText('Try again')).toBeOnTheScreen();
  });

  it.each([
    ['throws', () => mockReset.mockRejectedValue(new Error('Keystore unavailable'))],
    ['ends still locked', () => mockReset.mockResolvedValue(recovery('key-missing'))],
  ])('reports a reset that %s as failed and claims nothing was reset', async (_, arrange) => {
    setHealth(recovery('key-missing'));
    arrange();
    const alert = jest.spyOn(Alert, 'alert');
    renderBanner();
    fireEvent.press(screen.getByText('Details'));
    fireEvent.press(screen.getByText('Reset saved data'));
    const confirm = (alert.mock.calls[0]?.[2] ?? []).find(b => b.style === 'destructive');

    await act(async () => {
      confirm?.onPress?.();
    });

    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        text1: en.storageRecovery.resetFailed,
        autoHide: false,
      }),
    );
    expect(Toast.show).not.toHaveBeenCalledWith(
      expect.objectContaining({ text1: en.storageRecovery.resetDone }),
    );
    expect(screen.getByText('Reset saved data')).toBeOnTheScreen();
  });

  describe('while Try again or Reset runs', () => {
    const button = (name: string) => screen.getByRole('button', { name });
    const busy = (name: string): boolean =>
      (button(name).props['accessibilityState'] as { busy?: boolean }).busy === true;
    const expectAllDisabled = () => {
      for (const name of ['Try again', 'Reset saved data', en.common.close]) {
        expect(button(name)).toBeDisabled();
      }
    };

    it('spins only Try again while a retry runs, and holds every button', async () => {
      setHealth(recovery('key-missing'));
      mockRetry.mockReturnValue(new Promise(() => undefined));
      renderBanner();
      fireEvent.press(screen.getByText('Details'));

      await act(async () => {
        fireEvent.press(button('Try again'));
      });

      expect(busy('Try again')).toBe(true);
      expect(busy('Reset saved data')).toBe(false);
      expectAllDisabled();
    });

    it('never spins Try again for a confirmed reset: Reset spins, every button held', async () => {
      setHealth(recovery('key-missing'));
      mockReset.mockReturnValue(new Promise(() => undefined));
      const alert = jest.spyOn(Alert, 'alert');
      renderBanner();
      fireEvent.press(screen.getByText('Details'));
      fireEvent.press(button('Reset saved data'));
      const confirm = (alert.mock.calls[0]?.[2] ?? []).find(b => b.style === 'destructive');

      await act(async () => {
        confirm?.onPress?.();
      });

      expect(busy('Try again')).toBe(false);
      expect(busy('Reset saved data')).toBe(true);
      expectAllDisabled();
    });

    it('frees every button once the action settles', async () => {
      setHealth(recovery('key-missing'));
      mockRetry.mockResolvedValue(recovery('key-missing'));
      renderBanner();
      fireEvent.press(screen.getByText('Details'));

      await act(async () => {
        fireEvent.press(button('Try again'));
      });

      expect(busy('Try again')).toBe(false);
      expect(button('Reset saved data')).toBeEnabled();
      expect(button('Try again')).toBeEnabled();
    });
  });

  describe('returning to the foreground', () => {
    function captureAppState() {
      const handlers: Array<(state: string) => void> = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
        handlers.push(handler as (state: string) => void);
        return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
      });
      return async (state: string) => {
        await act(async () => {
          for (const handler of handlers) handler(state);
        });
      };
    }

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('shows the banner again after it was hidden', async () => {
      const emit = captureAppState();
      setHealth(recovery('key-missing'));
      renderBanner();
      fireEvent.press(screen.getByLabelText('Hide the locked data message'));
      expect(screen.queryByText('Details')).toBeNull();

      await emit('active');

      expect(screen.getByText('Details')).toBeOnTheScreen();
      expect(mockRetry).not.toHaveBeenCalled();
    });

    it('retries on its own when the keystore was what failed, and flushes on success', async () => {
      const emit = captureAppState();
      setHealth(recovery('secure-storage-unavailable'));
      mockRetry.mockResolvedValue(READY_HEALTH);
      renderBanner();

      await emit('background');
      expect(mockRetry).not.toHaveBeenCalled();
      await emit('active');

      expect(mockRetry).toHaveBeenCalledTimes(1);
      expect(mockFlush).toHaveBeenCalledTimes(1);
    });
  });
});
