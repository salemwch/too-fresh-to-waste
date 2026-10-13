/**
 * The contract between the server and real Socket.IO clients, over a real
 * connection: the gateway, its handshake middleware and the session re-check
 * behind an actual Socket.IO server, against MongoDB, driven by
 * `socket.io-client` (the version both apps ship).
 *
 * The other suites use fake sockets, which cannot show what a client actually
 * receives: whether the reason for a close arrives before the close, whether
 * the client sees the close as server-initiated (the only kind Socket.IO does
 * not retry, which both apps' recovery depends on), and whether the client
 * presents its `auth` again when it reconnects by hand (which the mobile app
 * depends on to send a refreshed token).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { createServer, type Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';

import { SOCKET_CLOSE_CODES, UserRole, UserStatus, WebSocketEvents } from '@foodwaste/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { Server } from 'socket.io';
import { io as connectClient, type Socket as ClientSocket } from 'socket.io-client';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  RefreshToken,
  type RefreshTokenDocument,
  RefreshTokenSchema,
} from '../../auth/schemas/refresh-token.schema';
import { SessionRevocationService } from '../../auth/services/session-revocation.service';
import { TokenService } from '../../auth/services/token.service';
import type { RedisService } from '../../redis/redis.service';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import type { AuthenticatedSocket } from '../interfaces/websocket.interface';
import { SocketSessionService } from '../socket-session.service';
import { WebSocketGateway } from '../websocket.gateway';
import { WebSocketService } from '../websocket.service';

const MONGO_URI = requireMongoTestUri();
const SECRET = 'socket-contract-test-secret-0123456789abcdef';
const jwt = new JwtService({ secret: SECRET });
const config = new ConfigService({
  JWT_SECRET: SECRET,
  JWT_REFRESH_SECRET: 'socket-contract-refresh-secret-0123456789abcdef',
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '30d',
});

/** Resolves with the first arguments of `event`, or rejects after `ms`. */
async function next<T = unknown>(client: ClientSocket, event: string, ms = 5_000): Promise<T> {
  const value = await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`no "${event}" within ${ms} ms`));
    }, ms);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
  return value;
}

describe('Socket.IO contract: what real clients see', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let tokens: TokenService;
  let sessions: SocketSessionService;
  let webSocketService: WebSocketService;
  let httpServer: HttpServer;
  let ioServer: Server;
  let url: string;
  const clients: ClientSocket[] = [];

  /** A signed-in account and one session, as login issues it. */
  const signIn = async () => {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      email: `${String(_id)}@example.com`,
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      tokenRevocationVersion: 0,
    });
    const pair = await tokens.generateTokenPair(
      String(_id),
      `${String(_id)}@example.com`,
      UserRole.CONSUMER,
    );
    return { userId: String(_id), ...pair };
  };

  /** A client whose `auth` callback reads `token()` on every attempt, and counts them. */
  const clientWith = (token: () => string) => {
    const counter = { authCalls: 0 };
    const client = connectClient(url, {
      transports: ['websocket'],
      reconnection: false,
      auth: callback => {
        counter.authCalls += 1;
        callback({ token: token() });
      },
    });
    clients.push(client);
    return { client, counter };
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `socket_contract_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    const refreshTokenModel = connection.model(
      RefreshToken.name,
      RefreshTokenSchema,
    ) as unknown as Model<RefreshTokenDocument>;
    // No Redis here: the ended-session list answers from this process and
    // MongoDB, which this suite does not read (sockets check sessions there).
    const noRedis = { isConnected: () => false } as unknown as RedisService;
    tokens = new TokenService(
      refreshTokenModel,
      jwt,
      config,
      new SessionRevocationService(config, noRedis, refreshTokenModel),
    );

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
    sessions = new SocketSessionService(jwt, config, accounts, webSocketService, tokens);
    const gateway = new WebSocketGateway(webSocketService, sessions);

    httpServer = createServer();
    ioServer = new Server(httpServer, { transports: ['websocket'] });
    gateway.afterInit(ioServer);
    // What Nest's adapter does for an OnGatewayConnection gateway.
    ioServer.on('connection', socket => {
      void gateway.handleConnection(socket as AuthenticatedSocket);
    });
    await new Promise<void>(resolve => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    for (const client of clients.splice(0)) {
      client.close();
    }
  });

  afterAll(async () => {
    sessions.stopRechecking();
    await new Promise<void>(resolve => {
      void ioServer.close(() => {
        resolve();
      });
    });
    await connection.dropDatabase();
    await connection.close();
  });

  it('authenticates a token that names its session, through the real handshake', async () => {
    const account = await signIn();
    const { client } = clientWith(() => account.accessToken);

    await expect(next(client, 'authenticated')).resolves.toEqual({ userId: account.userId });
  });

  it('says why before it closes, and the client sees a close it must not retry', async () => {
    const account = await signIn();
    const { client } = clientWith(() => account.accessToken);
    await next(client, 'authenticated');
    const seen: Array<[string, unknown]> = [];
    client.on(WebSocketEvents.UNAUTHORIZED, (payload: unknown) => {
      seen.push([WebSocketEvents.UNAUTHORIZED, payload]);
    });
    const closed = new Promise<string>(resolve => {
      client.once('disconnect', reason => {
        seen.push(['disconnect', reason]);
        resolve(reason);
      });
    });

    await tokens.endFamily(account.userId, account.familyId);
    await sessions.recheck(webSocketService.getLocalSockets());

    await expect(closed).resolves.toBe('io server disconnect');
    expect(seen).toEqual([
      [
        WebSocketEvents.UNAUTHORIZED,
        expect.objectContaining({ code: SOCKET_CLOSE_CODES.SESSION_REVOKED }),
      ],
      ['disconnect', 'io server disconnect'],
    ]);
  });

  it('presents its auth again when reconnected by hand, so a refreshed token is used', async () => {
    const account = await signIn();
    let current = account.accessToken;
    const { client, counter } = clientWith(() => current);
    await next(client, 'authenticated');

    await tokens.endFamily(account.userId, account.familyId);
    const closed = next(client, 'disconnect');
    await sessions.recheck(webSocketService.getLocalSockets());
    await closed;

    // The app signs in again (a new session); its next attempt reads the new
    // token, which is what the mobile client's auth callback relies on.
    const again = await tokens.generateTokenPair(
      account.userId,
      `${account.userId}@example.com`,
      UserRole.CONSUMER,
    );
    current = again.accessToken;
    client.connect();

    await expect(next(client, 'authenticated')).resolves.toEqual({ userId: account.userId });
    expect(counter.authCalls).toBe(2);
  });

  it('does not authenticate a handshake whose session has ended', async () => {
    const account = await signIn();
    await tokens.endFamily(account.userId, account.familyId);
    const { client } = clientWith(() => account.accessToken);

    await next(client, 'connected');
    await expect(next(client, 'authenticated', 1_000)).rejects.toThrow('no "authenticated"');
  });
});
