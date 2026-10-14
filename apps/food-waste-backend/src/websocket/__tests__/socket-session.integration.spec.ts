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
import { generateKeyPairSync } from 'node:crypto';

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AuthService } from '../../auth/auth.service';
import {
  RefreshToken,
  type RefreshTokenDocument,
  RefreshTokenSchema,
} from '../../auth/schemas/refresh-token.schema';
import { SessionRevocationService } from '../../auth/services/session-revocation.service';
import { TokenService } from '../../auth/services/token.service';
import { accessTokenSignOptions } from '../../auth/utils/access-token-keys';
import type { RedisService } from '../../redis/redis.service';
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
const REFRESH_SECRET = 'socket-session-refresh-secret-0123456789abcdef';
const config = new ConfigService({
  JWT_SECRET: SECRET,
  JWT_REFRESH_SECRET: REFRESH_SECRET,
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '30d',
});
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
      // A closed socket delivers nothing, so a reason sent after the
      // disconnect never reaches the client.
      if (!socket.connected) {
        return false;
      }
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
  let tokens: TokenService;
  let refreshTokenModel: Model<RefreshTokenDocument>;
  let accounts: UsersService;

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
    refreshTokenModel = connection.model(
      RefreshToken.name,
      RefreshTokenSchema,
    ) as unknown as Model<RefreshTokenDocument>;
    // The production session store: refresh tokens issued, rotated and revoked
    // by the real TokenService against this database.
    // No Redis here: the ended-session list answers from this process and
    // MongoDB, which this suite does not read (sockets check sessions there).
    const noRedis = { isConnected: () => false } as unknown as RedisService;
    tokens = new TokenService(
      refreshTokenModel,
      jwt,
      config,
      new SessionRevocationService(config, noRedis, refreshTokenModel),
    );

    // The production queries, run against this database. UsersService itself
    // needs twenty unrelated collaborators, so its two methods are bound to a
    // receiver that holds only the model they read.
    const receiver = { userModel } as unknown as UsersService;
    accounts = {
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
      tokens,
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
      // Same secret, another HMAC: without the ES256 key pair, HTTP and
      // sockets accept HS256 only (access-token-keys.ts).
      const hs512 = jwt.sign({ sub: String(id), ver: 0 }, { algorithm: 'HS512' });
      for (const token of [mfa, foreign, expired, hs512]) {
        await expect(sessions.authenticate(token)).resolves.toBeNull();
      }
    });

    describe('with the ES256 access-token key pair (F-07)', () => {
      const pair = generateKeyPairSync('ec', {
        namedCurve: 'P-256',
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      const es256Config = new ConfigService({
        JWT_SECRET: SECRET,
        JWT_ACCESS_PRIVATE_KEY: pair.privateKey,
        JWT_ACCESS_PUBLIC_KEY: pair.publicKey,
      });
      const es256Sessions = () =>
        new SocketSessionService(jwt, es256Config, accounts, webSocketService, tokens);
      const es256Token = (id: Types.ObjectId): string =>
        jwt.sign(
          { sub: String(id), ver: 0, email: 'claimed@example.com', role: UserRole.CONSUMER },
          accessTokenSignOptions(es256Config, 900),
        );

      it('opens a session for an ES256 access token', async () => {
        const id = await insertUser({ role: UserRole.MERCHANT });

        const session = await es256Sessions().authenticate(es256Token(id));

        expect(session?.account).toEqual(
          expect.objectContaining({ userId: String(id), role: UserRole.MERCHANT }),
        );
      });

      it('refuses an HS256 token once the key pair is set (no legacy window by default)', async () => {
        const id = await insertUser({});

        await expect(es256Sessions().authenticate(accessToken(id, 0))).resolves.toBeNull();
      });
    });

    it('refuses when the account lookup fails (fails closed)', async () => {
      const failing = new SocketSessionService(
        jwt,
        new ConfigService({ JWT_SECRET: SECRET }),
        {
          findAccessTokenSubject: jest.fn().mockRejectedValue(new Error('db down')),
        } as unknown as UsersService,
        webSocketService,
        tokens,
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

    it('does not move the rooms of a socket that closed during the session lookup', async () => {
      const { id, socket } = await openSocket({ role: UserRole.ADMIN });
      await userModel.collection.updateOne({ _id: id }, { $set: { role: UserRole.CONSUMER } });
      // The token from openSocket names no session, so attach one: only a
      // socket with a session reaches the session lookup's await.
      socket.sessionId = 'session-closing-during-lookup';
      const closingDuringSessionLookup = new SocketSessionService(
        jwt,
        config,
        {
          findAccessTokenSubjects: async (ids: readonly string[]) => {
            const subjects = await UsersService.prototype.findAccessTokenSubjects.call(
              { userModel } as unknown as UsersService,
              ids,
            );
            return subjects;
          },
        } as unknown as UsersService,
        webSocketService,
        {
          findLiveSessionIds: async (refs: ReadonlyArray<{ sessionId: string }>) => {
            const live = await Promise.resolve(new Set(refs.map(ref => ref.sessionId)));
            socket.connected = false; // the client leaves during this lookup
            return live;
          },
        },
      );

      const result = await closingDuringSessionLookup.recheck([socket]);

      // Not only no join (moveRole guards that too): no role move at all.
      expect(result.roleChanged).toBe(0);
      expect(socket.role).toBe(UserRole.ADMIN);
      expect(socket.rooms.has('role-consumer')).toBe(false);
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
        tokens,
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
        tokens,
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
        tokens,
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
        tokens,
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
  describe('sockets follow their session (refresh-token family)', () => {
    const signIn = async (id: Types.ObjectId) => {
      const pair = await tokens.generateTokenPair(
        String(id),
        `${String(id)}@example.com`,
        UserRole.CONSUMER,
      );
      return pair;
    };

    const connectWith = async (accessTokenValue: string): Promise<FakeSocket> => {
      const socket = fakeSocket();
      const session = await sessions.authenticate(accessTokenValue);
      if (session === null) {
        throw new Error('fixture session did not authenticate');
      }
      sessions.attach(socket, session);
      return socket;
    };

    /**
     * The real logout path for a browser, bound to the services it uses: the
     * session is read from the refresh token, then ended, as
     * AuthController.resolveLogoutTarget does. The HTTP route itself is
     * covered in access-token-revocation.integration.spec.ts.
     */
    const logOutDevice = async (id: Types.ObjectId, refreshToken: string): Promise<void> => {
      const receiver = {
        configService: config,
        jwtService: jwt,
        tokenService: tokens,
        logger: { log: () => undefined, warn: () => undefined },
      } as unknown as AuthService;
      const session = await AuthService.prototype.readRefreshSession.call(receiver, refreshToken);
      if (session?.userId !== String(id)) {
        throw new Error('fixture refresh token did not name its session');
      }
      await AuthService.prototype.logout.call(receiver, { kind: 'session', ...session });
    };

    const revokedWith = (socket: FakeSocket, code: string): boolean =>
      socket.connected === false &&
      socket.emitted.some(
        ([event, data]) =>
          event === WebSocketEvents.UNAUTHORIZED && (data as { code?: string }).code === code,
      );

    it('records the session a token names', async () => {
      const id = await insertUser({});
      const pair = await signIn(id);
      const session = await sessions.authenticate(pair.accessToken);
      expect(session?.sessionId).toBe(pair.familyId);
    });

    it("signing out one device ends that session's sockets, and only that session's", async () => {
      const id = await insertUser({});
      const phone = await signIn(id);
      const laptop = await signIn(id);
      const onPhone = await connectWith(phone.accessToken);
      const onLaptop = await connectWith(laptop.accessToken);

      await logOutDevice(id, phone.refreshToken);
      const result = await sessions.recheck([onPhone, onLaptop]);

      expect(result).toEqual({ checked: 2, revoked: 1, roleChanged: 0 });
      expect(revokedWith(onPhone, 'SESSION_REVOKED')).toBe(true);
      expect(onLaptop.connected).toBe(true);
      // The phone's access token is still within its 15 minutes, but a new
      // socket on the ended session is refused at the handshake.
      await expect(sessions.authenticate(phone.accessToken)).resolves.toBeNull();
    });

    it("a refresh keeps the session's sockets, including mid-rotation", async () => {
      const id = await insertUser({});
      const pair = await signIn(id);
      const socket = await connectWith(pair.accessToken);

      // The refresh path revokes the old token before it stores the new one.
      await tokens.rotateToken(pair.jti);
      expect((await sessions.recheck([socket])).revoked).toBe(0);
      await tokens.generateTokenPair(
        String(id),
        `${String(id)}@example.com`,
        UserRole.CONSUMER,
        undefined,
        pair.jti,
        pair.familyId,
      );

      const result = await sessions.recheck([socket]);
      expect(result.revoked).toBe(0);
      expect(socket.connected).toBe(true);
    });

    it('a rotation recovery keeps the session, including mid-recovery', async () => {
      const id = await insertUser({});
      const parent = await signIn(id);
      const socket = await connectWith(parent.accessToken);
      // A refresh whose response never reached the client: the parent is
      // rotated, the child stored and never used.
      await tokens.rotateToken(parent.jti);
      const reissue = async (): Promise<void> => {
        await tokens.generateTokenPair(
          String(id),
          `${String(id)}@example.com`,
          UserRole.CONSUMER,
          undefined,
          parent.jti,
          parent.familyId,
        );
      };
      await reissue();

      // The client retries with the parent: the real validation orphans the
      // child. Between that and the re-issue, no token of the family is
      // unrevoked; both revocations are inside the grace window.
      const retry = await tokens.validateRefreshToken(parent.refreshToken);
      expect(retry.isValid).toBe(true);
      await sessions.recheck([socket]);
      expect(socket.connected).toBe(true);

      await reissue();
      await sessions.recheck([socket]);
      expect(socket.connected).toBe(true);
    });

    it('a rotation whose successor was never stored ends the session after the grace window', async () => {
      const id = await insertUser({});
      const pair = await signIn(id);
      const socket = await connectWith(pair.accessToken);
      // The refresh revoked the old token, then failed before storing the new
      // one: no client can refresh this family any more.
      await tokens.rotateToken(pair.jti);
      await refreshTokenModel.updateMany(
        { familyId: pair.familyId },
        { $set: { revokedAt: new Date(Date.now() - 61_000) } },
      );

      await sessions.recheck([socket]);

      expect(revokedWith(socket, 'SESSION_REVOKED')).toBe(true);
    });

    it.each([
      ['refresh-token reuse', 'Token reuse detected - possible theft'],
      ['logout from every device', 'User logout (all devices)'],
      ['a password reset', 'Password reset'],
    ])('%s ends the session', async (_label, reason) => {
      const id = await insertUser({});
      const pair = await signIn(id);
      const socket = await connectWith(pair.accessToken);
      await tokens.revokeFamilyTokens(pair.familyId, reason);

      await sessions.recheck([socket]);

      expect(revokedWith(socket, 'SESSION_REVOKED')).toBe(true);
    });

    it('a session whose refresh tokens have all expired has ended', async () => {
      const id = await insertUser({});
      const pair = await signIn(id);
      const socket = await connectWith(pair.accessToken);
      await refreshTokenModel.updateMany(
        { familyId: pair.familyId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );

      await sessions.recheck([socket]);

      expect(revokedWith(socket, 'SESSION_REVOKED')).toBe(true);
    });

    it('a token issued before sessions existed is decided by account and version only', async () => {
      // Such a token names no session, and this account has no refresh token
      // at all: a session check would end the socket. Ending it at expiry
      // instead would cut the feed of web builds that do not reconnect.
      const id = await insertUser({});
      const socket = await connectWith(accessToken(id, 0));
      expect(socket.sessionId).toBeUndefined();

      expect(await sessions.recheck([socket])).toEqual({
        checked: 1,
        revoked: 0,
        roleChanged: 0,
      });
      expect(socket.connected).toBe(true);

      await userModel.collection.updateOne({ _id: id }, { $set: { status: UserStatus.SUSPENDED } });
      await sessions.recheck([socket]);
      expect(revokedWith(socket, 'SESSION_REVOKED')).toBe(true);
    });

    it('a failed session lookup keeps open sockets and refuses new ones', async () => {
      const id = await insertUser({});
      const pair = await signIn(id);
      const socket = await connectWith(pair.accessToken);
      await logOutDevice(id, pair.refreshToken);
      const lookupDown = new SocketSessionService(
        jwt,
        config,
        {
          findAccessTokenSubject: async (userId: string) => {
            const subject = await UsersService.prototype.findAccessTokenSubject.call(
              { userModel } as unknown as UsersService,
              userId,
            );
            return subject;
          },
          findAccessTokenSubjects: async (ids: readonly string[]) => {
            const subjects = await UsersService.prototype.findAccessTokenSubjects.call(
              { userModel } as unknown as UsersService,
              ids,
            );
            return subjects;
          },
        } as unknown as UsersService,
        webSocketService,
        { findLiveSessionIds: jest.fn().mockRejectedValue(new Error('db down')) },
      );

      const result = await lookupDown.recheck([socket]);
      expect(result.revoked).toBe(0);
      expect(socket.connected).toBe(true);
      const fresh = await signIn(id);
      await expect(lookupDown.authenticate(fresh.accessToken)).resolves.toBeNull();
    });
  });
});
