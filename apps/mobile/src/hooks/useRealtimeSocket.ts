import { useEffect } from 'react';

import { AuthFlowState } from '@/features/auth/types';

/**
 * Keeps the real-time socket connected while the user is signed in, and only
 * then. Signing out (or any other auth state) disconnects it; signing in again
 * connects a new one, which the socket service re-subscribes.
 *
 * The service is required lazily, so Socket.IO is not loaded until a signed-in
 * user needs it.
 */
export function useRealtimeSocket(flowState: AuthFlowState): void {
  useEffect(() => {
    if (flowState !== AuthFlowState.AUTHENTICATED) {
      return undefined;
    }

    const { socketService } =
      require('@/services/socketService') as typeof import('@/services/socketService');
    socketService.connect();

    return () => {
      socketService.disconnect();
    };
  }, [flowState]);
}
