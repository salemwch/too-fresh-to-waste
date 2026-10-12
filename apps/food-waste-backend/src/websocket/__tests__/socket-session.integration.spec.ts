/**
 * WebSocket sessions are decided against the account (audit F-25), proven
 * against a real MongoDB with the production account queries.
 *
 * Reproduced first on 84f0a81d: a token for an account that does not exist,
 * claiming `role: admin`, was authenticated at the handshake and joined
 * `role-admin`.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus, WEBSOCKET_ROOMS, WebSocketEvents } from '@foodwaste/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { WebSocketAuthGuard } from '../guards/websocket-auth.guard';
import type { AuthenticatedSocket } from '../interfaces/websocket.interface';
import { SocketSessionService } from '../socket-session.service';
import { WebSocketGateway } from '../websocket.gateway';
import { WebSocketService } from '../websocket.service';

const MONGO_URI = requireMongoTestUri();
const SECRET = 'socket-session-test-secret-0123456789abcdef';
const jwt = new JwtService({ secret: SECRET });
const ADMIN_ALERTS = WEBSOCKET_ROOMS.ADMIN_ALERTS.name;
const GLOBAL = WEBSOCKET_ROOMS.GLOBAL.name;

type FakeSocket = AuthenticatedSocket & {
  rooms: Set<string>;
  emitted: Array<[string, unknown]>;
  connected: boolean;
  /** The argument disconnect() was called with: `true` closes the transport. */
  closedWith: boolean | undefined;
};

/** A socket that records what the server does to it, so tests assert state. */
function fakeSocket(token?: string): FakeSocket {
  const rooms = new Set<string>(['socket-id']);
  const emitted: Array<[string, unknown]> = [];
  const listeners = new Map<string, Array<() => void>>();
  const listen = (event: string, fn: () => void) => {
    listeners.set(event, [...(listeners.get(event) ?? []), fn]);
    return socket;
  };
  const socket = {
    id: 'socket-id',
    connected: true,
    isAuthenticated: false,
    rooms,
    emitted,
    closedWith: undefined as boolean | undefined,
    handshake: { auth: token === undefined ? {} : { token }, query: {}, headers: {} },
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
    disconnect: (close?: boolean) => {
      socket.connected = false;
      socket.closedWith = close;
      for (const fn of listeners.get('disconnect') ?? []) {
        fn();
      }
      return socket;
    },
  };
  return socket as unknown as FakeSocket;
}

function accessToken(userId: Types.ObjectId, ver: number, claimedRole = UserRole.ADMIN): string {
  // The token's role claim is deliberately wrong for most accounts below: the
  // account's role must win.
  return jwt.sign(
    { sub: String(userId), ver, email: 'claimed@example.com', role: claimedRole },
    { expiresIn: '15m' },
  );
}

describe('WebSocket sessions follow the account (F-25)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let sessions: SocketSessionService;
  let webSocketService: WebSocketService;

  const insertUser = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      email: `${String(_id)}@example.com`,
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      tokenRevocationVersion: 0,
      ...fields,
    });
    return _id;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `socket_session_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;

    // The production queries, run against this database. UsersService itself
    // needs twenty unrelated collaborators, so its two methods are bound to a
    // receiver that holds only the model they read.
    const receiver = { userModel } as unknown as UsersService;
    const accounts = {
      findAccessTokenSubject: async (id: string) => {
        const subject = await UsersService.prototype.findAccessTokenSubject.call(receiver, id);
        return subject;
      },
      findAccessTokenSubjects: async (ids: readonly string[]) => {
        const subjects = await UsersService.prototype.findAccessTokenSubjects.call(receiver, ids);
        return subjects;
      },
    } as unknown as UsersService;

    webSocketService = new WebSocketService();
    sessions = new SocketSessionService(
      jwt,
      new ConfigService({ JWT_SECRET: SECRET }),
      accounts,
      webSocketService,
    );
  });

  afterAll(async () => {
    sessions.stopRechecking();
    await connection.dropDatabase();
    await connection.close();
  });

  describe('authenticate', () => {
    it('opens a session for an ACTIVE account, with the role from the account, not the token', async () => {
      const id = await insertUser({ role: UserRole.CONSUMER });
      const session = await sessions.authenticate(accessToken(id, 0, UserRole.ADMIN));
      expect(session).toEqual({
        account: expect.objectContaining({ userId: String(id), role: UserRole.CONSUMER }),
        tokenVersion: 0,
      });
    });

    it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.PENDING])(
      'refuses an account whose status is %s',
      async status => {
        const id = await insertUser({ status });
        await expect(sessions.authenticate(accessToken(id, 0))).resolves.toBeNull();
      },
    );

    it('refuses a token issued before the account revoked its sessions', async () => {
      const id = await insertUser({ tokenRevocationVersion: 1 });
      await expect(sessions.authenticate(accessToken(id, 0))).resolves.toBeNull();
    });

    it('refuses a soft-deleted account and one that does not exist', async () => {
      const deleted = await insertUser({ deletedAt: new Date() });
      await expect(sessions.authenticate(accessToken(deleted, 0))).resolves.toBeNull();
      await expect(sessions.authenticate(accessToken(new Types.ObjectId(), 0))).resolves.toBeNull();
    });

    it('refuses the MFA step token, a foreign signature, an expired token and another algorithm', async () => {
      const id = await insertUser({});
      const mfa = jwt.sign({ sub: String(id), purpose: 'mfa' }, { expiresIn: '5m' });
      const foreign = new JwtService({ secret: 'another-secret-0123456789abcdef' }).sign({
        sub: String(id),
        ver: 0,
      });
      const expired = jwt.sign({
        sub: String(id),
        ver: 0,
        exp: Math.floor(Date.now() / 1000) - 60,
      });
      // Same secret, another HMAC: HTTP accepts HS256 only (jwt.strategie.ts).
      const hs512 = jwt.sign({ sub: String(id), ver: 0 }, { algorithm: 'HS512' });
      for (const token of [mfa, foreign, expired, hs512]) {
        await expect(sessions.authenticate(token)).resolves.toBeNull();
      }
    });

    it('refuses when the account lookup fails (fails closed)', async () => {
      const failing = new SocketSessionService(
        jwt,
        new ConfigService({ JWT_SECRET: SECRET }),
        {
          findAccessTokenSubject: jest.fn().mockRejectedValue(new Error('db down')),
        } as unknown as UsersService,
        webSocketService,
      );
      const id = await insertUser({});
      await expect(failing.authenticate(accessToken(id, 0))).resolves.toBeNull();
    });
  });

  describe('recheck of open sockets', () => {
    const openSocket = async (
      fields: Record<string, unknown>,
    ): Promise<{
      id: Types.ObjectId;
      socket: FakeSocket;
    }> => {
      const id = await insertUser(fields);
      const socket = fakeSocket();
      const session = await sessions.authenticate(accessToken(id, 0));
      if (session === null) {
        throw new Error('fixture account did not authenticate');
      }
      sessions.attach(socket, session);
      await socket.join(`user-${String(id)}`);
      await socket.join(`role-${String(socket.role)}`);
      await socket.join(GLOBAL);
      return { id, socket };
    };

    it('keeps a socket whose account is unchanged', async () => {
      const { socket } = await openSocket({});
      const result = await sessions.recheck([socket]);
      expect(result).toEqual({ checked: 1, revoked: 0, roleChanged: 0 });
      expect(socket.connected).toBe(true);
    });

    it('ends the socket of an account suspended after it connected', async () => {
      const { id, socket } = await openSocket({});
      await userModel.collection.updateOne({ _id: id }, { $set: { status: UserStatus.SUSPENDED } });

      const result = await sessions.recheck([socket]);

      expect(result.revoked).toBe(1);
      expect(socket.connected).toBe(false);
      expect(socket.closedWith).toBe(true);
      expect(socket.isAuthenticated).toBe(false);
      expect(socket.emitted).toContainEqual([
        WebSocketEvents.UNAUTHORIZED,
        expect.objectContaining({ code: 'SESSION_REVOKED' }),
      ]);
    });

    it('ends the socket after "log out of all devices" bumps the revocation version', async () => {
      const { id, socket } = await openSocket({});
      await userModel.collection.updateOne({ _id: id }, { $inc: { tokenRevocationVersion: 1 } });
      await sessions.recheck([socket]);
      expect(socket.connected).toBe(false);
    });

    it('moves a demoted admin out of admin rooms without disconnecting', async () => {
      const { id, socket } = await openSocket({ role: UserRole.ADMIN });
      await socket.join(ADMIN_ALERTS);
      await userModel.collection.updateOne({ _id: id }, { $set: { role: UserRole.CONSUMER } });

      const result = await sessions.recheck([socket]);

      expect(result.roleChanged).toBe(1);
      expect(socket.connected).toBe(true);
      expect(socket.role).toBe(UserRole.CONSUMER);
      expect([...socket.rooms].sort()).toEqual(
        [GLOBAL, 'role-consumer', 'socket-id', `user-${String(id)}`].sort(),
      );
    });

    it('moves an account stored without a role out of its role rooms, into no role room', async () => {
      const { id, socket } = await openSocket({ role: UserRole.ADMIN });
      await socket.join(ADMIN_ALERTS);
      // lean() skips the schema default, so the account reads back with no role.
      await userModel.collection.updateOne({ _id: id }, { $unset: { role: '' } });

      await sessions.recheck([socket]);

      expect(socket.connected).toBe(true);
      expect([...socket.rooms].sort()).toEqual([GLOBAL, 'socket-id', `user-${String(id)}`].sort());
    });

    it('does not move the rooms of a socket that closed during the account lookup', async () => {
      const { id, socket } = await openSocket({ role: UserRole.ADMIN });
      await userModel.collection.updateOne({ _id: id }, { $set: { role: UserRole.CONSUMER } });
      const closingDuringLookup = new SocketSessionService(
        jwt,
        new ConfigService({ JWT_SECRET: SECRET }),
        {
          findAccessTokenSubjects: async (ids: readonly string[]) => {
            const subjects = await UsersService.prototype.findAccessTokenSubjects.call(
              { userModel } as unknown as UsersService,
              ids,
            );
            socket.connected = false;
            return subjects;
          },
        } as unknown as UsersService,
        webSocketService,
      );

      const result = await closingDuringLookup.recheck([socket]);

      expect(result.checked).toBe(0);
      expect(socket.rooms.has('role-consumer')).toBe(false);
    });

    it('treats a socket with no recorded token version as revoked', async () => {
      const { socket } = await openSocket({});
      delete socket.tokenVersion;
      await sessions.recheck([socket]);
      expect(socket.connected).toBe(false);
    });

    it('ignores a socket that is not authenticated, even one that carries a user id', async () => {
      const { id, socket: unauthenticated } = await openSocket({});
      await userModel.collection.updateOne({ _id: id }, { $set: { status: UserStatus.SUSPENDED } });
      unauthenticated.isAuthenticated = false;
      const result = await sessions.recheck([unauthenticated]);
      expect(result.checked).toBe(0);
      expect(unauthenticated.connected).toBe(true);
    });

    it('ignores a socket that has already closed', async () => {
      const { socket: closed } = await openSocket({ status: UserStatus.ACTIVE });
      closed.connected = false;
      const result = await sessions.recheck([closed]);
      expect(result.checked).toBe(0);
    });

    it('decides every socket of one sweep, matched to its own account', async () => {
      // One account with two sockets, one suspended, one soft-deleted (which
      // the batch lookup leaves out entirely), in a single sweep.
      const { id: activeId, socket: first } = await openSocket({});
      const second = fakeSocket();
      const again = await sessions.authenticate(accessToken(activeId, 0));
      if (again === null) {
        throw new Error('fixture account did not authenticate');
      }
      sessions.attach(second, again);
      const { id: suspendedId, socket: suspended } = await openSocket({});
      const { id: deletedId, socket: deleted } = await openSocket({});
      await userModel.collection.updateOne(
        { _id: suspendedId },
        { $set: { status: UserStatus.SUSPENDED } },
      );
      await userModel.collection.updateOne({ _id: deletedId }, { $set: { deletedAt: new Date() } });

      const result = await sessions.recheck([suspended, first, deleted, second]);

      expect(result).toEqual({ checked: 4, revoked: 2, roleChanged: 0 });
      expect([first, second].map(s => s.connected)).toEqual([true, true]);
      expect([suspended, deleted].map(s => s.connected)).toEqual([false, false]);
    });

    it('does not join the new role room for a socket that closes while leaving the old one', async () => {
      const { id, socket } = await openSocket({ role: UserRole.ADMIN });
      await userModel.collection.updateOne({ _id: id }, { $set: { role: UserRole.CONSUMER } });
      const leave = socket.leave.bind(socket);
      socket.leave = ((room: string) => {
        void leave(room);
        socket.connected = false; // the client leaves at this await
      }) as typeof socket.leave;

      await sessions.recheck([socket]);

      expect(socket.rooms.has('role-consumer')).toBe(false);
    });

    it('keeps every socket when the account lookup fails (fails open)', async () => {
      const { socket } = await openSocket({});
      const failing = new SocketSessionService(
        jwt,
        new ConfigService({ JWT_SECRET: SECRET }),
        {
          findAccessTokenSubjects: jest.fn().mockRejectedValue(new Error('db down')),
        } as unknown as UsersService,
        webSocketService,
      );
      const result = await failing.recheck([socket]);
      expect(result.checked).toBe(0);
      expect(socket.connected).toBe(true);
    });
  });

  describe('handshake, connection and message guard use the session', () => {
    let gateway: WebSocketGateway;
    let middleware: (socket: unknown, next: () => void) => void;
    let guard: WebSocketAuthGuard;
    const contextFor = (socket: FakeSocket) =>
      ({ switchToWs: () => ({ getClient: () => socket }) }) as never;

    beforeAll(() => {
      gateway = new WebSocketGateway(webSocketService, sessions);
      gateway.afterInit({
        use: (fn: typeof middleware) => {
          middleware = fn;
        },
        on: () => undefined,
      } as never);
      guard = new WebSocketAuthGuard(sessions, webSocketService);
    });

    const handshake = async (socket: FakeSocket): Promise<void> => {
      await new Promise<void>(resolve => {
        middleware(socket, resolve);
      });
    };

    it('does not authenticate the socket of a suspended account', async () => {
      const id = await insertUser({ status: UserStatus.SUSPENDED });
      const socket = fakeSocket(accessToken(id, 0));
      await handshake(socket);
      await gateway.handleConnection(socket);
      expect(socket.isAuthenticated).toBe(false);
      expect(socket.rooms.has(`user-${String(id)}`)).toBe(false);
      expect(socket.emitted.find(([event]) => event === 'authenticated')).toBeUndefined();
      socket.disconnect(); // clears the authentication timeout the connection armed
    });

    it('authenticates an ACTIVE account with its own role, and registers it once connected', async () => {
      const id = await insertUser({ role: UserRole.CONSUMER });
      const socket = fakeSocket(accessToken(id, 0, UserRole.ADMIN));

      await handshake(socket);
      expect(socket.isAuthenticated).toBe(true);
      expect(socket.role).toBe(UserRole.CONSUMER);

      await gateway.handleConnection(socket);
      expect(socket.rooms.has(`user-${String(id)}`)).toBe(true);
      expect(socket.rooms.has('role-consumer')).toBe(true);
      expect(socket.rooms.has('role-admin')).toBe(false);
      expect(socket.emitted).toContainEqual(['authenticated', { userId: String(id) }]);
    });

    it('does not register a socket whose client left before the connection opened', async () => {
      // A client that leaves during the account lookup never connects, so it
      // never fires `disconnect`: anything registered at the handshake would
      // stay behind, marking the user online with a socket that is gone.
      const id = await insertUser({});
      await handshake(fakeSocket(accessToken(id, 0)));
      expect(webSocketService.isUserOnline(String(id))).toBe(false);
    });

    it('lets a socket without a token through unauthenticated', async () => {
      const socket = fakeSocket();
      await handshake(socket);
      expect(socket.isAuthenticated).toBe(false);
    });

    it('does not register a socket whose client leaves during the guard lookup', async () => {
      const id = await insertUser({});
      const socket = fakeSocket(accessToken(id, 0));
      const leavingDuringLookup = new SocketSessionService(
        jwt,
        new ConfigService({ JWT_SECRET: SECRET }),
        {
          findAccessTokenSubject: async (userId: string) => {
            const subject = await UsersService.prototype.findAccessTokenSubject.call(
              { userModel } as unknown as UsersService,
              userId,
            );
            socket.connected = false;
            return subject;
          },
        } as unknown as UsersService,
        webSocketService,
      );

      await expect(
        new WebSocketAuthGuard(leavingDuringLookup, webSocketService).canActivate(
          contextFor(socket),
        ),
      ).resolves.toBe(false);
      expect(webSocketService.isUserOnline(String(id))).toBe(false);
      expect(socket.isAuthenticated).toBe(false);
    });

    it('refuses a message from a socket whose account is not ACTIVE', async () => {
      const suspended = await insertUser({ status: UserStatus.SUSPENDED });
      const socket = fakeSocket(accessToken(suspended, 0));
      await expect(guard.canActivate(contextFor(socket))).resolves.toBe(false);
      expect(socket.isAuthenticated).toBe(false);
    });

    it('authenticates a socket that connected without a session on its first message', async () => {
      const id = await insertUser({ role: UserRole.MERCHANT });
      const socket = fakeSocket(accessToken(id, 0, UserRole.ADMIN));

      await expect(guard.canActivate(contextFor(socket))).resolves.toBe(true);

      expect(socket.role).toBe(UserRole.MERCHANT);
      expect(socket.rooms.has(`user-${String(id)}`)).toBe(true);
      expect(socket.rooms.has('role-merchant')).toBe(true);
    });

    it('passes an authenticated socket without reading the account again', async () => {
      const id = await insertUser({});
      const socket = fakeSocket(accessToken(id, 0));
      await handshake(socket);
      const lookupsDown = new SocketSessionService(
        jwt,
        new ConfigService({ JWT_SECRET: SECRET }),
        {
          findAccessTokenSubject: jest.fn().mockRejectedValue(new Error('db down')),
        } as unknown as UsersService,
        webSocketService,
      );

      await expect(
        new WebSocketAuthGuard(lookupsDown, webSocketService).canActivate(contextFor(socket)),
      ).resolves.toBe(true);
    });

    it('a message between a demotion and the re-check does not hide the role change', async () => {
      const id = await insertUser({ role: UserRole.ADMIN });
      const socket = fakeSocket(accessToken(id, 0));
      await handshake(socket);
      await gateway.handleConnection(socket);
      webSocketService.joinRoom(socket, ADMIN_ALERTS);
      expect(socket.rooms.has(ADMIN_ALERTS)).toBe(true);

      await userModel.collection.updateOne({ _id: id }, { $set: { role: UserRole.CONSUMER } });
      // join_room, get_stats and the location messages all pass the guard.
      await expect(guard.canActivate(contextFor(socket))).resolves.toBe(true);
      const result = await sessions.recheck([socket]);

      expect(result.roleChanged).toBe(1);
      expect(socket.role).toBe(UserRole.CONSUMER);
      expect(socket.rooms.has(ADMIN_ALERTS)).toBe(false);
      expect(socket.rooms.has('role-admin')).toBe(false);
      expect(socket.rooms.has('role-consumer')).toBe(true);
    });
  });
});
