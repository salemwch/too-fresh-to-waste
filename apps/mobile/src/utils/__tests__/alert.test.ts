/**
 * `showAlert` in a production build. A question (any button with an action)
 * is a native dialog in every build: it waits for the tap, and nothing runs
 * without one. Before 2026-11-06 production showed a toast and ran the first
 * non-cancel button 4 s later, so "Delete account?" deleted the account with
 * no tap. A message without actions stays a toast.
 */
import { Alert } from 'react-native';

import { showAlert } from '../alert';
import { showErrorToast, showInfoToast } from '../toast';

jest.mock('@/config/environment', () => {
  const actual = jest.requireActual<typeof import('@/config/environment')>('@/config/environment');
  return { ...actual, environment: { ...actual.environment, isProduction: true } };
});
jest.mock('../toast', () => ({
  showErrorToast: jest.fn(),
  showInfoToast: jest.fn(),
  showSuccessToast: jest.fn(),
}));

type NativeButton = { text?: string; onPress?: () => void; style?: string };

describe('showAlert in a production build', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    alertSpy.mockRestore();
  });

  it('asks a question with the native dialog and runs nothing until a tap', () => {
    const onDelete = jest.fn();

    showAlert('Delete account?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: onDelete },
    ]);
    jest.advanceTimersByTime(60_000);

    expect(onDelete).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(showInfoToast).not.toHaveBeenCalled();
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it('runs a button only when the user taps it', async () => {
    const onDelete = jest.fn();

    showAlert('Delete account?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: onDelete },
    ]);
    const buttons = alertSpy.mock.calls[0][2] as NativeButton[];
    buttons.find(b => b.text === 'Delete')?.onPress?.();
    await Promise.resolve();

    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('shows a message without actions as a toast, and runs nothing later', () => {
    showAlert('Could not save', 'Try again.', undefined, { type: 'error' });
    showAlert('Thanks', undefined, [{ text: 'OK' }]);
    jest.advanceTimersByTime(60_000);

    expect(showErrorToast).toHaveBeenCalledWith('Could not save', 'Try again.');
    expect(showInfoToast).toHaveBeenCalledWith('Thanks', undefined);
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
