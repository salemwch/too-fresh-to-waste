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
    // The lookup yields. A client that left meanwhile has already been
    // cleaned up, so registering it now would leave entries nothing removes.
    if (client.connected === false) {
      return false;
    }
    // Another message from the same socket may have authenticated it during
    // the lookup. Attaching again could overwrite its role without moving its
    // rooms, which only recheck() may do.
    if (client.isAuthenticated === true && client.userId) {
      return true;
    }
    if (session === null) {
      this.logger.warn(`WebSocket message with an invalid or revoked session from ${client.id}`);
      return false;
    }

    this.sessions.attach(client, session);
    try {
      await this.webSocketService.registerUserSocket(client);
    } catch (error) {
      // Thrown here, the error would reach the client through the exception
      // filter. The socket is authenticated either way, and join_room
      // registers it again.
      this.logger.error(`Registering socket ${client.id} failed: ${(error as Error).message}`);
    }
    return true;
  }
}
