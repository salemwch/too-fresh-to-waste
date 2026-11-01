import { beginDeviceSignOut } from '@/features/notifications/services/deviceSignOut';
import { queryClient } from '@/lib/react-query/queryClient';
import { setSessionHandlers } from '@/services/sessionHandlers';

import { forceLocalLogout, refreshTokenAsync } from './authSlice';

/**
 * Hands the network layer the session work it cannot import without a cycle
 * (see `services/sessionHandlers.ts`). Called once, by the store setup, right
 * after the store is created.
 */
export function registerSessionHandlers(): void {
  setSessionHandlers({
    refresh: async dispatch => {
      const action = await dispatch(refreshTokenAsync());
      if (refreshTokenAsync.fulfilled.match(action)) return { fulfilled: true };
      return { fulfilled: false, payload: action.payload };
    },
    endRejectedSession: dispatch => {
      // No access token: the server has just refused this session, so a
      // DELETE with its token would be refused too.
      const startDeviceUnlink = beginDeviceSignOut(null);
      queryClient.clear();
      dispatch(forceLocalLogout());
      return startDeviceUnlink;
    },
  });
}
