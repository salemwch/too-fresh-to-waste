/**
 * useRealtimeSocket — the app's only caller of the socket service
 *
 * Every other test drives the service directly, so nothing failed if App.tsx
 * stopped connecting it or connected it for the wrong auth state. The decision
 * is asserted across the whole AuthFlowState enum, so a state added later
 * fails here rather than in the field.
 */

import { renderHook } from '@testing-library/react-native';

import { AuthFlowState } from '@/features/auth/types';

import { useRealtimeSocket } from '../useRealtimeSocket';

const mockConnect = jest.fn();
const mockDisconnect = jest.fn();

jest.mock('@/services/socketService', () => ({
  socketService: {
    connect: () => {
      mockConnect();
    },
    disconnect: () => {
      mockDisconnect();
    },
  },
}));

describe('useRealtimeSocket', () => {
  beforeEach(() => {
    mockConnect.mockClear();
    mockDisconnect.mockClear();
  });

  it.each(Object.values(AuthFlowState))('connects only when signed in (state %s)', state => {
    renderHook(() => {
      useRealtimeSocket(state);
    });

    expect(mockConnect).toHaveBeenCalledTimes(state === AuthFlowState.AUTHENTICATED ? 1 : 0);
  });

  it('disconnects when the user leaves the signed-in state, and connects again on return', () => {
    const { rerender } = renderHook(
      ({ state }: { state: AuthFlowState }) => {
        useRealtimeSocket(state);
      },
      { initialProps: { state: AuthFlowState.AUTHENTICATED } },
    );

    rerender({ state: AuthFlowState.UNAUTHENTICATED });
    expect(mockDisconnect).toHaveBeenCalledTimes(1);

    rerender({ state: AuthFlowState.AUTHENTICATED });
    expect(mockConnect).toHaveBeenCalledTimes(2);
  });

  it('disconnects when the app unmounts while signed in', () => {
    const { unmount } = renderHook(() => {
      useRealtimeSocket(AuthFlowState.AUTHENTICATED);
    });

    unmount();

    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });
});
