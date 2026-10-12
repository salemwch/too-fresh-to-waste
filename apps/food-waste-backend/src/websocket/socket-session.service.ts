import {
  SOCKET_CLOSE_CODES,
  type SocketCloseCode,
  UserRole,
  WEBSOCKET_ROOMS,
} from '@foodwaste/shared';
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { parse as parseCookies } from 'cookie';

import { type SessionRef, TokenService } from '../auth/services/token.service';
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
 *
 * A socket also follows its session: the refresh-token family its token was
 * issued in (`sid`). HTTP can let an access token run out its 15 minutes after
 * a logout, because the token is short-lived; a socket is not, so signing out
 * one device ends that device's sockets too (TokenService.findLiveSessionIds).
 */

/** How often each process re-checks the accounts behind its own open sockets. */
export const SOCKET_SESSION_RECHECK_MS = 60_000;

export interface SocketSession {
  account: AuthenticatedAccount;
  /** The account's revocation version when the token was issued. */
  tokenVersion: number;
  /** The token's session (`sid`). Absent on tokens issued before the claim. */
  sessionId?: string;
  /** The token's `exp`, in seconds. Read only for tokens without a session. */
  expiresAt?: number;
}

export interface SocketRecheckResult {
  checked: number;
  /** Ended because the account or the session no longer authenticates. */
  revoked: number;
  /** Ended because a token without a session expired (see recheck()). */
  expired: number;
  roleChanged: number;
}

/** Why the server ended a socket, as sent in the `unauthorized` event. */
export type SocketEndReason = Extract<SocketCloseCode, 'SESSION_REVOKED' | 'TOKEN_EXPIRED'>;

type AccountLookup = Pick<UsersService, 'findAccessTokenSubject' | 'findAccessTokenSubjects'>;
type SessionLookup = Pick<TokenService, 'findLiveSessionIds'>;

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
    @Inject(TokenService) private readonly sessions: SessionLookup,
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
   * ACTIVE, or past the token's revocation version, and a token whose session
   * has ended (a logout on that device). A failed lookup also refuses:
   * authentication fails closed, as it does over HTTP.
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
      if (claims.sid !== undefined) {
        const live = await this.sessions.findLiveSessionIds([
          { userId: claims.userId, sessionId: claims.sid },
        ]);
        if (!live.has(claims.sid)) {
          return null;
        }
      }
      const exp = payload['exp'];
      return {
        account: decision.account,
        tokenVersion: claims.ver,
        ...(claims.sid !== undefined ? { sessionId: claims.sid } : {}),
        ...(typeof exp === 'number' ? { expiresAt: exp } : {}),
      };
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
    if (session.sessionId !== undefined) {
      socket.sessionId = session.sessionId;
    }
    if (session.expiresAt !== undefined) {
      socket.tokenExpiresAt = session.expiresAt;
    }
    socket.isAuthenticated = true;
  }

  /**
   * Re-applies the account check to open sockets. A socket whose account is
   * gone, inactive, or past its token's revocation version is told why and
   * disconnected. A socket whose account changed role keeps its connection and
   * has its rooms moved, because clients do not reconnect after a
   * server-initiated disconnect.
   *
   * A socket whose session has ended (signing out that device, refresh-token
   * reuse, logout from every device, a password change, or its last refresh
   * token expiring) is ended the same way.
   *
   * An expired access token is not a reason by itself: the session outlives
   * it through refresh, and is what the socket follows. The exception is a
   * token issued before the `sid` claim existed, which names no session; its
   * socket is ended with TOKEN_EXPIRED when the token expires, so the client
   * reconnects with a current one. That path empties itself within 15
   * minutes of the deploy that introduced `sid`.
   *
   * A failed lookup leaves the sockets it would have decided as they are
   * (fails open) until the next run, rather than dropping every client during
   * a database blip.
   */
  async recheck(sockets: readonly AuthenticatedSocket[]): Promise<SocketRecheckResult> {
    const open = sockets.filter(s => s.isAuthenticated && s.userId && s.connected !== false);
    const result: SocketRecheckResult = { checked: 0, revoked: 0, expired: 0, roleChanged: 0 };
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

    const current: Array<{ socket: AuthenticatedSocket; role: UserRole }> = [];
    for (const socket of open) {
      // The lookups and every room move yield, and a client can leave
      // meanwhile. A closed socket has already left its rooms; joining one now
      // would leave a membership behind that no disconnect will clean up.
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
        this.end(socket, SOCKET_CLOSE_CODES.SESSION_REVOKED);
        continue;
      }
      current.push({ socket, role: decision.account.role });
    }

    const live = await this.liveSessions(current.map(({ socket }) => socket));
    for (const { socket, role } of current) {
      if (socket.connected === false) {
        continue;
      }
      if (socket.sessionId !== undefined) {
        if (live !== null && !live.has(socket.sessionId)) {
          result.revoked += 1;
          this.end(socket, SOCKET_CLOSE_CODES.SESSION_REVOKED);
          continue;
        }
      } else if (
        socket.tokenExpiresAt !== undefined &&
        Date.now() >= socket.tokenExpiresAt * 1000
      ) {
        result.expired += 1;
        this.end(socket, SOCKET_CLOSE_CODES.TOKEN_EXPIRED);
        continue;
      }
      if (role !== socket.role) {
        result.roleChanged += 1;
        await this.moveRole(socket, role);
      }
    }
    return result;
  }

  /**
   * The live sessions among these sockets', or null when the lookup fails, in
   * which case no socket is ended for its session this run.
   */
  private async liveSessions(sockets: readonly AuthenticatedSocket[]): Promise<Set<string> | null> {
    const refs: SessionRef[] = [];
    for (const socket of sockets) {
      if (socket.sessionId !== undefined) {
        refs.push({ userId: socket.userId, sessionId: socket.sessionId });
      }
    }
    if (refs.length === 0) {
      return new Set();
    }
    try {
      const live = await this.sessions.findLiveSessionIds(refs);
      return live;
    } catch (error) {
      this.logger.warn(
        `Socket session check skipped: lookup failed (${(error as Error).message}). ` +
          'Open sockets are kept until the next run.',
      );
      return null;
    }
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
        .then(({ revoked, expired, roleChanged }) => {
          if (revoked > 0 || expired > 0 || roleChanged > 0) {
            this.logger.log(
              `Socket re-check: ${revoked} revoked, ${expired} expired, ${roleChanged} role changes`,
            );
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

  /**
   * Tells the client why, then closes the socket. SESSION_REVOKED means the
   * client must not reconnect on this session; TOKEN_EXPIRED means it should
   * reconnect once it holds a current token.
   */
  private end(socket: AuthenticatedSocket, reason: SocketEndReason): void {
    socket.emit(WebSocketEvents.UNAUTHORIZED, {
      message:
        reason === SOCKET_CLOSE_CODES.SESSION_REVOKED
          ? 'Your session has ended. Please sign in again.'
          : 'Your connection needs a current session. Reconnecting.',
      code: reason,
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
