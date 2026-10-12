/**
 * The gateway's connection lifecycle and the re-check timer it starts
 * (audit F-25). The account rules themselves are proven against a real
 * MongoDB in socket-session.integration.spec.ts; here the account lookup is a
 * table, so fake timers can drive the 30-second authentication timeout and the
 * 60-second re-check without a database.
 */
import { UserRole, UserStatus, WebSocketEvents } from '@foodwaste/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';

import { COOKIE_NAMES } from '../../common/utils/cookie-security.util';
import type { UsersService } from '../../users/user.service';
import { WebSocketAuthGuard } from '../guards/websocket-auth.guard';
import type { AuthenticatedSocket } from '../interfaces/websocket.interface';
import { SOCKET_SESSION_RECHECK_MS, SocketSessionService } from '../socket-session.service';
import { AUTH_TIMEOUT_MS, WebSocketGateway } from '../websocket.gateway';
import { WebSocketService } from '../websocket.service';

const SECRET = 'gateway-test-secret-0123456789abcdef';
const jwt = new JwtService({ secret: SECRET });

type Listener = (...args: unknown[]) => void;

/** A socket that records what the server does to it, so tests assert state. */
function fakeSocket(id: string, handshake: Record<string, unknown> = {}) {
  const listeners = new Map<string, Listener[]>();
  const rooms = new Set<string>([id]);
  const emitted: Array<[string, unknown]> = [];
  const listen = (event: string, fn: Listener) => {
    listeners.set(event, [...(listeners.get(event) ?? []), fn]);
    return socket;
  };
  const socket = {
    id,
    connected: true,
    isAuthenticated: false,
    rooms,
    emitted,
    closedWith: undefined as boolean | undefined,
    handshake: { auth: {}, query: {}, headers: {}, ...handshake },
    join: (room: string) => {
      rooms.add(room);
    },
    leave: (room: string) => {
      rooms.delete(room);
    },
    emit: (event: string, data: unknown) => {
      emitted.push([event, data]);
      return true;
    },
    on: listen,
    once: listen,
    /** Runs the server's listeners for an event, as an incoming client event would. */
    receive: (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    disconnect: (close?: boolean) => {
      socket.connected = false;
      socket.closedWith = close;
      socket.receive('disconnect');
      return socket;
    },
  };
  return socket as typeof socket & AuthenticatedSocket;
}

type FakeSocket = ReturnType<typeof fakeSocket>;

/** An account table standing in for UsersService's two lookups. */
function accountTable() {
  const statuses = new Map<string, UserStatus>();
  const subject = (id: string) => ({
    _id: new Types.ObjectId(id),
    email: `${id}@example.com`,
    role: UserRole.CONSUMER,
    status: statuses.get(id) ?? UserStatus.ACTIVE,
    tokenRevocationVersion: 0,
  });
  const lookup = {
    findAccessTokenSubject: async (id: string) => {
      const found = await Promise.resolve(subject(id));
      return found;
    },
    findAccessTokenSubjects: async (ids: readonly string[]) => {
      const found = await Promise.resolve(ids.map(subject));
      return found;
    },
  } as unknown as UsersService;
  return { statuses, lookup };
}

function sessionsWith(lookup: UsersService, webSocketService: WebSocketService) {
  return new SocketSessionService(
    jwt,
    new ConfigService({ JWT_SECRET: SECRET }),
    lookup,
    webSocketService,
  );
}

const contextFor = (socket: FakeSocket) =>
  ({ switchToWs: () => ({ getClient: () => socket }) }) as never;

// Promises and the JWT library keep working under fake timers.
const FAKE_TIMERS: Parameters<typeof jest.useFakeTimers>[0] = {
  doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
};

describe('SocketSessionService.extractToken', () => {
  const sessions = sessionsWith(accountTable().lookup, new WebSocketService());
  const cookie = `${COOKIE_NAMES.ACCESS_TOKEN}=from-cookie; theme=dark`;

  it.each<[string, Record<string, unknown>, string | null]>([
    ['the handshake auth token', { auth: { token: 'from-auth' } }, 'from-auth'],
    ['a Bearer header', { headers: { authorization: 'Bearer from-header' } }, 'from-header'],
    [
      'a lower-case bearer scheme',
      { headers: { authorization: 'bearer from-header' } },
      'from-header',
    ],
    ['the access-token cookie', { headers: { cookie } }, 'from-cookie'],
    [
      'the auth token over the cookie',
      { auth: { token: 'from-auth' }, headers: { cookie } },
      'from-auth',
    ],
    [
      'the cookie when the auth token is empty',
      { auth: { token: '' }, headers: { cookie } },
      'from-cookie',
    ],
    [
      'nothing from another authorization scheme',
      { headers: { authorization: 'Basic abc' } },
      null,
    ],
    ['nothing from the query string', { query: { token: 'from-url' } }, null],
    ['nothing from another cookie', { headers: { cookie: 'theme=dark' } }, null],
    ['nothing when no credential is sent', {}, null],
  ])('reads %s', (_label, handshake, expected) => {
    expect(sessions.extractToken(fakeSocket('s', handshake))).toBe(expected);
  });
});

describe('WebSocketGateway authentication timeout', () => {
  let webSocketService: WebSocketService;
  let gateway: WebSocketGateway;
  let guard: WebSocketAuthGuard;

  beforeEach(() => {
    jest.useFakeTimers(FAKE_TIMERS);
    webSocketService = new WebSocketService();
    const sessions = sessionsWith(accountTable().lookup, webSocketService);
    gateway = new WebSocketGateway(webSocketService, sessions);
    guard = new WebSocketAuthGuard(sessions, webSocketService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('closes a socket that stays unauthenticated, transport included', async () => {
    const socket = fakeSocket('anonymous');
    await gateway.handleConnection(socket);

    jest.advanceTimersByTime(AUTH_TIMEOUT_MS);

    expect(socket.closedWith).toBe(true);
    expect(socket.emitted).toContainEqual([
      WebSocketEvents.ERROR,
      { message: 'Authentication timeout', code: 'AUTH_TIMEOUT' },
    ]);
  });

  it('cannot be cancelled by the client sending `authenticated` itself', async () => {
    const socket = fakeSocket('claims-to-be-authenticated');
    await gateway.handleConnection(socket);

    socket.receive('authenticated');
    jest.advanceTimersByTime(AUTH_TIMEOUT_MS);

    expect(socket.connected).toBe(false);
  });

  it('keeps a socket that authenticates through a guarded message in time', async () => {
    const userId = String(new Types.ObjectId());
    const token = jwt.sign({ sub: userId, ver: 0 }, { expiresIn: '15m' });
    const socket = fakeSocket('late', { auth: { token } });
    await gateway.handleConnection(socket);

    await expect(guard.canActivate(contextFor(socket))).resolves.toBe(true);
    jest.advanceTimersByTime(AUTH_TIMEOUT_MS);

    expect(socket.connected).toBe(true);
    expect(webSocketService.isUserOnline(userId)).toBe(true);
  });

  it('registers a socket authenticated at the handshake and arms no timeout for it', async () => {
    const userId = String(new Types.ObjectId());
    const socket = fakeSocket('authenticated');
    socket.userId = userId;
    socket.role = UserRole.CONSUMER;
    socket.isAuthenticated = true;

    await gateway.handleConnection(socket);

    expect(jest.getTimerCount()).toBe(0);
    expect(socket.rooms.has(`user-${userId}`)).toBe(true);
    expect(socket.emitted).toContainEqual(['authenticated', { userId }]);
  });

  it('drops the timeout when the client leaves first', async () => {
    const socket = fakeSocket('leaves');
    await gateway.handleConnection(socket);
    expect(jest.getTimerCount()).toBe(1);

    socket.receive('disconnect');

    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('WebSocketGateway re-check timer', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('re-checks the sockets this process holds on every tick, from afterInit', async () => {
    jest.useFakeTimers(FAKE_TIMERS);
    const { statuses, lookup } = accountTable();
    const webSocketService = new WebSocketService();
    const sessions = sessionsWith(lookup, webSocketService);
    const gateway = new WebSocketGateway(webSocketService, sessions);
    let onConnection: (socket: FakeSocket) => void = () => undefined;
    gateway.afterInit({
      use: () => undefined,
      on: (event: string, fn: (socket: FakeSocket) => void) => {
        if (event === 'connection') {
          onConnection = fn;
        }
      },
    } as never);

    const connect = (): { userId: string; socket: FakeSocket } => {
      const userId = String(new Types.ObjectId());
      const socket = fakeSocket(`socket-${userId}`);
      sessions.attach(socket, {
        account: { userId, email: `${userId}@example.com`, role: UserRole.CONSUMER },
        tokenVersion: 0,
      });
      onConnection(socket);
      return { userId, socket };
    };

    const first = connect();
    statuses.set(first.userId, UserStatus.SUSPENDED);
    await jest.advanceTimersByTimeAsync(SOCKET_SESSION_RECHECK_MS);
    expect(first.socket.closedWith).toBe(true);

    // A finished run must release the overlap guard, or only one tick ever runs.
    const second = connect();
    statuses.set(second.userId, UserStatus.SUSPENDED);
    await jest.advanceTimersByTimeAsync(SOCKET_SESSION_RECHECK_MS);
    expect(second.socket.closedWith).toBe(true);

    sessions.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });
});
