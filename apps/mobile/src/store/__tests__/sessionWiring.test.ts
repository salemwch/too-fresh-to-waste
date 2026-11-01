/**
 * The store setup is the one place that hands the network layer its session
 * work (services/sessionHandlers.ts). If it stopped doing so, nothing would
 * fail to compile: every 401 would be kept as "not registered yet", so a
 * session the server refused would never be signed out. Loading the real
 * store must leave the handlers registered.
 */
import { getSessionHandlers } from '@/services/sessionHandlers';

// The store's other inputs, reduced to what creating it needs: their native
// modules (geolocation, MMKV, AppState timers) are not what is under test.
jest.mock('@/store/slices/locationSlice', () => ({
  __esModule: true,
  default: (state: Record<string, unknown> = {}) => state,
}));
jest.mock('@/store/middleware/authSessionMiddleware', () => ({
  authSessionMiddleware: () => (next: (action: unknown) => unknown) => next,
}));
jest.mock('@/utils/mmkvStorage', () => ({
  isMMKVAvailable: () => false,
  mmkvStorage: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}));
jest.mock('@/lib/react-query/queryClient', () => ({ queryClient: { clear: jest.fn() } }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe('store setup', () => {
  // redux-persist arms a rehydration timeout when the store is created.
  beforeAll(() => jest.useFakeTimers());
  afterAll(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('registers the session handlers when the store is created', () => {
    expect(getSessionHandlers()).toBeNull();

    jest.requireActual<typeof import('@/store')>('@/store');

    const handlers = getSessionHandlers();
    expect(handlers).not.toBeNull();
    expect(typeof handlers?.refresh).toBe('function');
    expect(typeof handlers?.endRejectedSession).toBe('function');
  });
});
