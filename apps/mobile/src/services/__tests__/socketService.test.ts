/**
 * socketService — authenticates, keeps its subscribers, recovers from server closes
 *
 * Mobile real-time never worked: the service connected without a token, so
 * the server treated the socket as anonymous, refused its `join_room` and
 * closed it after 30 seconds, and Socket.IO does not retry a disconnect the
 * server initiated. Its `on()` also attached to the current socket only, so a
 * screen that subscribed before `connect()` received nothing.
 *
 * Driven through a fake `socket.io-client` that records what the service
 * registers, so these assert what reaches a subscriber and when the service
 * reconnects.
 */

import { SOCKET_CLOSE_CODES, WebSocketEvents } from '@foodwaste/shared';
import { io } from 'socket.io-client';

import { SecureStorage } from '@/services/SecureStorage';

import { SocketService } from '../socketService';

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/config/environment', () => ({
  environment: { api: { websocketUrl: 'wss://api.example.test' } },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: { getAccessToken: jest.fn() },
}));

type Handler = (...args: unknown[]) => void;
type AuthOption = (callback: (data: Record<string, unknown>) => void) => void;

interface FakeSocket {
  id: string;
  connected: boolean;
  handlers: Map<string, Handler[]>;
  on: jest.Mock;
  off: jest.Mock;
  emit: jest.Mock;
  connect: jest.Mock;
  disconnect: jest.Mock;
  /** Runs the handlers registered for an event, as the network would. */
  fire: (event: string, ...args: unknown[]) => void;
}

const mockCreated: FakeSocket[] = [];

function mockMakeFakeSocket(): FakeSocket {
  const handlers = new Map<string, Handler[]>();
  const socket: FakeSocket = {
    id: `socket-${mockCreated.length + 1}`,
    connected: true,
    handlers,
    on: jest.fn((event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    }),
    off: jest.fn((event: string, handler?: Handler) => {
      handlers.set(
        event,
        handler === undefined ? [] : (handlers.get(event) ?? []).filter(h => h !== handler),
      );
    }),
    emit: jest.fn(),
    connect: jest.fn(() => {
      socket.connected = true;
    }),
    disconnect: jest.fn(() => {
      socket.connected = false;
      socket.fire('disconnect', 'io client disconnect');
    }),
    fire: (event, ...args) => {
      for (const handler of handlers.get(event) ?? []) {
        handler(...args);
      }
    },
  };
  return socket;
}

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => {
    const socket = mockMakeFakeSocket();
    mockCreated.push(socket);
    return socket;
  }),
}));

const ioMock = io as unknown as jest.Mock;
const getAccessToken = SecureStorage.getAccessToken as jest.Mock;

/** The `auth` option the service passed to io(), resolved as Socket.IO would. */
async function handshakeAuth(call = 0): Promise<Record<string, unknown>> {
  const options = ioMock.mock.calls[call]?.[1] as { auth: AuthOption };
  const data = await new Promise<Record<string, unknown>>(resolve => {
    options.auth(resolve);
  });
  return data;
}

const serverCloses = (socket: FakeSocket, event: string, code?: string): void => {
  if (code !== undefined) {
    socket.fire(event, { message: 'closing', code });
  }
  socket.connected = false;
  socket.fire('disconnect', 'io server disconnect');
};

describe('socketService', () => {
  let service: SocketService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockCreated.length = 0;
    service = new SocketService();
  });

  afterEach(() => {
    service.disconnect();
    jest.useRealTimers();
  });

  describe('authentication', () => {
    it('presents the access token from the Keychain', async () => {
      getAccessToken.mockResolvedValue('access-1');
      service.connect();
      await expect(handshakeAuth()).resolves.toEqual({ token: 'access-1' });
    });

    it('reads the token again on every attempt, so a reconnect uses the refreshed one', async () => {
      getAccessToken.mockResolvedValueOnce('access-1').mockResolvedValueOnce('access-2');
      service.connect();
      await handshakeAuth();
      await expect(handshakeAuth()).resolves.toEqual({ token: 'access-2' });
    });

    it.each([
      ['no token stored', () => getAccessToken.mockResolvedValue(null)],
      ['the Keychain failing', () => getAccessToken.mockRejectedValue(new Error('locked'))],
    ])('connects without credentials on %s, instead of never connecting', async (_l, arrange) => {
      arrange();
      service.connect();
      await expect(handshakeAuth()).resolves.toEqual({});
    });
  });

  describe('subscribers', () => {
    it('delivers to a subscriber that registered before connect()', () => {
      const handler = jest.fn();
      service.on('community:bag_updated', handler);
      service.connect();

      mockCreated[0]?.fire('community:bag_updated', { bags: 3 });

      expect(handler).toHaveBeenCalledWith({ bags: 3 });
    });

    it('keeps subscribers across a disconnect and a new connection', () => {
      const handler = jest.fn();
      service.connect();
      service.on('community:bag_updated', handler);
      service.disconnect();
      service.connect();

      mockCreated[1]?.fire('community:bag_updated', { bags: 4 });

      expect(handler).toHaveBeenCalledWith({ bags: 4 });
    });

    it("stops delivering after off(), without removing the service's own handlers", () => {
      const handler = jest.fn();
      service.on('connect', handler);
      service.connect();
      service.off('connect');

      mockCreated[0]?.fire('connect');

      expect(handler).not.toHaveBeenCalled();
      // The service still joins the global room on connect.
      expect(mockCreated[0]?.emit).toHaveBeenCalledWith(WebSocketEvents.JOIN_ROOM, {
        room: 'global',
      });
    });
  });

  describe('server-initiated disconnects', () => {
    it.each([
      ['an authentication timeout', WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT],
      ['an expired token', WebSocketEvents.UNAUTHORIZED, SOCKET_CLOSE_CODES.TOKEN_EXPIRED],
      ['no stated reason', WebSocketEvents.ERROR, undefined],
    ])('reconnects after %s', (_label, event, code) => {
      service.connect();
      const socket = mockCreated[0] as FakeSocket;

      serverCloses(socket, event, code);
      jest.runOnlyPendingTimers();

      expect(socket.connect).toHaveBeenCalledTimes(1);
    });

    it('does not reconnect after SESSION_REVOKED', () => {
      service.connect();
      const socket = mockCreated[0] as FakeSocket;

      serverCloses(socket, WebSocketEvents.UNAUTHORIZED, SOCKET_CLOSE_CODES.SESSION_REVOKED);
      jest.runAllTimers();

      expect(socket.connect).not.toHaveBeenCalled();
    });

    it('leaves a dropped transport to Socket.IO, which retries it by itself', () => {
      service.connect();
      const socket = mockCreated[0] as FakeSocket;

      socket.fire('disconnect', 'transport close');
      jest.runAllTimers();

      expect(socket.connect).not.toHaveBeenCalled();
    });

    it('does not reconnect a socket the app disconnected meanwhile', () => {
      service.connect();
      const socket = mockCreated[0] as FakeSocket;

      serverCloses(socket, WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT);
      service.disconnect();
      jest.runAllTimers();

      expect(socket.connect).not.toHaveBeenCalled();
    });

    it('rejoins the global room on every connect', () => {
      service.connect();
      const socket = mockCreated[0] as FakeSocket;

      socket.fire('connect');
      socket.fire('connect');

      expect(socket.emit).toHaveBeenCalledTimes(2);
    });
  });
});
