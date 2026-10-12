import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';

import { AuthenticatedSocket } from '../interfaces/websocket.interface';
import { SocketSessionService } from '../socket-session.service';
import { WebSocketService } from '../websocket.service';

/**
 * Guards socket messages with the same account check as HTTP requests
 * (SocketSessionService): a valid access token for an ACTIVE account at the
 * token's revocation version, with the role taken from the account.
 *
 * A socket authenticated at the handshake passes without another lookup. Its
 * session is held current by SocketSessionService.recheck(), which ends a
 * revoked socket and moves a changed role's rooms. Re-reading the account here
 * would add a query per message, and rewriting the role here would hide a
 * demotion from the re-check while leaving the old rooms joined.
 *
 * A socket that is not authenticated yet (its handshake carried no usable
 * session, for example during a database blip) is authenticated here from
 * its handshake credentials, then registered for its user and role rooms.
 */
@Injectable()
export class WebSocketAuthGuard implements CanActivate {
  private readonly logger = new Logger(WebSocketAuthGuard.name);

  constructor(
    private readonly sessions: SocketSessionService,
    private readonly webSocketService: WebSocketService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const client: AuthenticatedSocket = context.switchToWs().getClient();
    if (client.isAuthenticated === true && client.userId) {
      return true;
    }

    const token = this.sessions.extractToken(client);
    if (!token) {
      this.logger.warn(`WebSocket message without token from ${client.id}`);
      return false;
    }

    const session = await this.sessions.authenticate(token);
    if (session === null) {
      this.logger.warn(`WebSocket message with an invalid or revoked session from ${client.id}`);
      return false;
    }

    this.sessions.attach(client, session);
    await this.webSocketService.registerUserSocket(client);
    return true;
  }
}
