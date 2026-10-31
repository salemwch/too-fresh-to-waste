/**
 * A return to the app, while signed in, asks for a permission report; the
 * report itself sends only on a change (osPermissionRegistration.test.ts).
 */

import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('../../services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
}));

import { useReportOsPermissionOnResume } from '../useReportOsPermissionOnResume';

type Listener = (state: AppStateStatus) => void;
let listeners: Listener[] = [];
const remove = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  listeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.push(listener as Listener);
    return {
      remove: () => {
        remove();
        listeners = listeners.filter(l => l !== listener);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
});

const emit = (state: AppStateStatus) =>
  act(() => {
    listeners.forEach(l => l(state));
  });

describe('useReportOsPermissionOnResume', () => {
  it('reports on each return to the app while signed in', () => {
    renderHook(() => useReportOsPermissionOnResume(true));
    emit('background');
    emit('active');
    emit('active');
    expect(mockReport).toHaveBeenCalledTimes(2);
  });

  it('does not report on leaving the app', () => {
    renderHook(() => useReportOsPermissionOnResume(true));
    emit('background');
    emit('inactive');
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('does not listen while signed out', () => {
    renderHook(() => useReportOsPermissionOnResume(false));
    emit('active');
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('stops listening on sign-out', () => {
    const { rerender } = renderHook(
      ({ signedIn }: { signedIn: boolean }) => useReportOsPermissionOnResume(signedIn),
      {
        initialProps: { signedIn: true },
      },
    );
    rerender({ signedIn: false });
    expect(remove).toHaveBeenCalledTimes(1);
    emit('active');
    expect(mockReport).not.toHaveBeenCalled();
  });
});
