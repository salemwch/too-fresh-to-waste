import { UserRole, WEBSOCKET_ROOMS } from '@foodwaste/shared';
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { parse as parseCookies } from 'cookie';

import {
  type AuthenticatedAccount,
  decideAccessToken,
  readAccessTokenClaims,
} from '../auth/strategies/access-token-subject';
import { COOKIE_NAMES } from '../common/utils/cookie-security.util';
import { UsersService } from '../users/user.service';

import { type AuthenticatedSocket, WebSocketEvents } from './interfaces/websocket.interface';
import { WebSocketService } from './websocket.service';

/**
 * WebSocket sessions, decided against the account the way HTTP requests are.
 *
 * The handshake and the message guard used to check only the token's
 * signature, take the role from its claims, and never look at an open socket
 * again. A suspended user, a user after "log out of all devices", and a demoted
 * administrator kept their real-time connection and the rooms it had joined.
 * This service applies the HTTP rule (access-token-subject.ts) when a socket
 * authenticates, and re-applies it to every open socket on a timer.
 *
 * After authentication the socket's role changes only in recheck(), which
 * moves its rooms with it. Anything else that rewrote the role would leave
 * the old rooms joined and hide the change from the next re-check.
 */

/** How often each process re-checks the accounts behind its own open sockets. */
export const SOCKET_SESSION_RECHECK_MS = 60_000;

export interface SocketSession {
  account: AuthenticatedAccount;
  /** The account's revocation version when the token was issued. */
  tokenVersion: number;
}

export interface SocketRecheckResult {
  checked: number;
  revoked: number;
  roleChanged: number;
}

type AccountLookup = Pick<UsersService, 'findAccessTokenSubject' | 'findAccessTokenSubjects'>;

@Injectable()
export class SocketSessionService implements OnModuleDestroy {
  private readonly logger = new Logger(SocketSessionService.name);
  private timer: NodeJS.Timeout | undefined;
  private recheckRunning = false;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @Inject(UsersService) private readonly accounts: AccountLookup,
    private readonly webSocketService: WebSocketService,
  ) {}

  /**
   * The access token a socket presented when it connected: the handshake
   * `auth.token` (the socket equivalent of a header), a Bearer header, or the
   * access-token cookie. Never the query string: a token in the URL lands in
   * proxy and platform request logs, and no client has ever sent one there.
   */
  extractToken(socket: AuthenticatedSocket): string | null {
    const handshake = socket.handshake as AuthenticatedSocket['handshake'] | undefined;
    const authToken: unknown = handshake?.auth?.['token'];
    if (typeof authToken === 'string' && authToken !== '') {
      return authToken;
    }
    const bearer = /^Bearer\s+(\S+)$/i.exec(handshake?.headers?.authorization ?? '');
    if (bearer?.[1] !== undefined) {
      return bearer[1];
    }
    const cookieHeader = handshake?.headers?.cookie;
    if (cookieHeader === undefined || cookieHeader === '') {
      return null;
    }
    return parseCookies(cookieHeader)[COOKIE_NAMES.ACCESS_TOKEN] ?? null;
  }

  /**
   * The session a token opens, or null. Null for a bad signature, an algorithm
   * other than the HS256 HTTP accepts, an expired token, anything that is not
   * an access token (the MFA step token), and an account that is missing, not
   * ACTIVE, or past the token's revocation version. A failed account lookup
   * also refuses: authentication fails closed, as it does over HTTP.
   */
  async authenticate(token: string): Promise<SocketSession | null> {
    const secret = this.configService.get<string>('JWT_SECRET');
    if (!secret) {
      this.logger.error('JWT_SECRET is not configured; refusing socket authentication');
      return null;
    }

    let payload: Record<string, unknown>;
    try {
      payload = await this.jwtService.verifyAsync<Record<string, unknown>>(token, {
        secret,
        algorithms: ['HS256'],
      });
    } catch {
      return null;
    }

    const claims = readAccessTokenClaims(payload);
    if (claims === null) {
      return null;
    }

    try {
      const subject = await this.accounts.findAccessTokenSubject(claims.userId);
      const decision = decideAccessToken(claims, subject);
      if (!decision.ok) {
        return null;
      }
      return { account: decision.account, tokenVersion: claims.ver };
    } catch (error) {
      this.logger.error(
        `Socket authentication refused: account lookup failed (${(error as Error).message})`,
      );
      return null;
    }
  }

  /**
   * Marks a socket that is not yet authenticated as belonging to the session's
   * account. Only for that first step: an authenticated socket's role changes
   * in recheck(), which moves its rooms with it.
   */
  attach(socket: AuthenticatedSocket, session: SocketSession): void {
    socket.userId = session.account.userId;
    socket.email = session.account.email;
    socket.role = session.account.role;
    socket.tokenVersion = session.tokenVersion;
    socket.isAuthenticated = true;
  }

  /**
   * Re-applies the account check to open sockets. A socket whose account is
   * gone, inactive, or past its token's revocation version is told why and
   * disconnected. A socket whose account changed role keeps its connection and
   * has its rooms moved, because clients do not reconnect after a
   * server-initiated disconnect.
   *
   * An expired access token is deliberately not a reason, for the same
   * reason. So a socket lives as long as the account stays ACTIVE at the
   * token's revocation version. Revoking refresh tokens alone does not end it,
   * because that leaves the version unchanged: signing out one device,
   * refresh-token reuse, and `logout` without a refresh cookie (which revokes
   * every refresh token). `POST /auth/logout-all`, a password reset and a
   * status change do end it.
   *
   * A failed account lookup leaves every socket as it is (fails open) until
   * the next run, rather than dropping every client during a database blip.
   */
  async recheck(sockets: readonly AuthenticatedSocket[]): Promise<SocketRecheckResult> {
    const open = sockets.filter(s => s.isAuthenticated && s.userId && s.connected !== false);
    const result: SocketRecheckResult = { checked: 0, revoked: 0, roleChanged: 0 };
    if (open.length === 0) {
      return result;
    }

    let subjects;
    try {
      subjects = await this.accounts.findAccessTokenSubjects([...new Set(open.map(s => s.userId))]);
    } catch (error) {
      this.logger.warn(
        `Socket re-check skipped: account lookup failed (${(error as Error).message}). ` +
          'Open sockets are kept until the next run.',
      );
      return result;
    }
    const byId = new Map(subjects.map(subject => [String(subject._id), subject]));

    for (const socket of open) {
      // The lookup and every room move yield, and a client can leave meanwhile.
      // A closed socket has already left its rooms; joining one now would
      // leave a membership behind that no disconnect will clean up.
      if (socket.connected === false) {
        continue;
      }
      result.checked += 1;
      // A socket authenticated without a recorded version cannot prove it is
      // current, so it is treated as revoked rather than trusted.
      const decision = decideAccessToken(
        { userId: socket.userId, ver: socket.tokenVersion ?? -1 },
        byId.get(socket.userId) ?? null,
      );
      if (!decision.ok) {
        result.revoked += 1;
        this.end(socket);
        continue;
      }
      if (decision.account.role !== socket.role) {
        result.roleChanged += 1;
        await this.moveRole(socket, decision.account.role);
      }
    }
    return result;
  }

  /** Runs recheck() on this process's sockets every SOCKET_SESSION_RECHECK_MS. */
  startRechecking(localSockets: () => readonly AuthenticatedSocket[]): void {
    this.stopRechecking();
    this.timer = setInterval(() => {
      if (this.recheckRunning) {
        return;
      }
      this.recheckRunning = true;
      this.recheck(localSockets())
        .then(({ revoked, roleChanged }) => {
          if (revoked > 0 || roleChanged > 0) {
            this.logger.log(`Socket re-check: ${revoked} revoked, ${roleChanged} role changes`);
          }
        })
        .catch((error: unknown) => {
          this.logger.error(`Socket re-check failed: ${(error as Error).message}`);
        })
        .finally(() => {
          this.recheckRunning = false;
        });
    }, SOCKET_SESSION_RECHECK_MS);
    this.timer.unref();
  }

  stopRechecking(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  onModuleDestroy(): void {
    this.stopRechecking();
  }

  private end(socket: AuthenticatedSocket): void {
    socket.emit(WebSocketEvents.UNAUTHORIZED, {
      message: 'Your session has ended. Please sign in again.',
      code: 'SESSION_REVOKED',
    });
    socket.isAuthenticated = false;
    socket.disconnect(true);
  }

  /**
   * Leaves the old role room and every room the new role may not join, then
   * joins the new role room. Rooms the new role may join are not joined for it:
   * those are opt-in through join_room, as they are at sign-in.
   *
   * `role` is typed as required, but the account is read with lean(), which
   * skips the schema default, so a document stored without one yields
   * undefined at runtime. Hence the guards below.
   */
  private async moveRole(socket: AuthenticatedSocket, role: UserRole): Promise<void> {
    const previous = socket.role;
    socket.role = role;
    if (previous !== undefined && previous !== null) {
      await socket.leave(`role-${previous}`);
    }
    for (const room of Object.values(WEBSOCKET_ROOMS)) {
      const allowed: readonly UserRole[] | undefined =
        'allowedRoles' in room ? room.allowedRoles : undefined;
      if (
        allowed !== undefined &&
        (role === undefined || !allowed.includes(role)) &&
        socket.rooms.has(room.name)
      ) {
        this.webSocketService.leaveRoom(socket, room.name);
      }
    }
    // No `role-undefined` room (registerUserSocket's rule too), and no join
    // for a socket that closed while the rooms above were being left: its
    // rooms are already cleaned up, and a join now would outlive it.
    if (role !== undefined && role !== null && socket.connected !== false) {
      await socket.join(`role-${role}`);
    }
  }
}
