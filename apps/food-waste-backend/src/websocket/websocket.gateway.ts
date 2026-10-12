import { UseGuards, Logger, UseFilters } from '@nestjs/common';
import {
  WebSocketGateway as WSGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';

import { WebSocketExceptionFilter } from './filters/websocket-exception.filter';
import { WebSocketAuthGuard } from './guards/websocket-auth.guard';
import { AuthenticatedSocket, WebSocketEvents } from './interfaces/websocket.interface';
import { SocketSessionService } from './socket-session.service';
import { WebSocketService } from './websocket.service';

/** How long a connected socket may stay unauthenticated before it is closed. */
export const AUTH_TIMEOUT_MS = 30_000;

@WSGateway({
  cors: {
    origin:
      (process.env['CORS_ORIGINS'] ?? '')
        .split(',')
        .map(o => o.trim())
        .filter(Boolean).length > 0
        ? (process.env['CORS_ORIGINS'] ?? '').split(',').map(o => {
            const trimmed = o.trim();
            return trimmed.startsWith('regex:')
              ? new RegExp(trimmed.slice('regex:'.length))
              : trimmed;
          })
        : [
            'http://localhost:3000',
            'http://localhost:3001',
            'http://localhost:8081',
            'http://10.0.2.2:8081',
            'capacitor://localhost',
            'ionic://localhost',
          ],
    credentials: true,
  },
  namespace: '/',
})
@UseFilters(WebSocketExceptionFilter)
export class WebSocketGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(WebSocketGateway.name);

  constructor(
    private readonly webSocketService: WebSocketService,
    private readonly sessions: SocketSessionService,
  ) {}

  afterInit(server: Server): void {
    this.webSocketService.setServer(server);

    // Authenticate every socket at connect-time using the handshake credentials.
    // Registration waits for the connection (handleConnection): a client that
    // leaves while the account is being looked up never connects, so it never
    // fires `disconnect` either, and an entry made here would never be removed.
    server.use((socket: Socket, next: () => void) => {
      void this.authenticateHandshake(socket as AuthenticatedSocket).finally(next);
    });

    // Sessions are decided against the account, so an open socket has to be
    // re-checked when the account changes after it connected.
    this.sessions.startRechecking(() => this.webSocketService.getLocalSockets());

    this.logger.log('🚀 WebSocket Gateway initialized');
  }

  /**
   * Authenticates a connecting socket against the account its token names
   * (SocketSessionService). Without a valid session the socket proceeds
   * unauthenticated: it may join public rooms, the message guard refuses the
   * rest, and the authentication timeout closes it.
   */
  async authenticateHandshake(client: AuthenticatedSocket): Promise<void> {
    const token = this.sessions.extractToken(client);
    if (!token) {
      return;
    }
    try {
      const session = await this.sessions.authenticate(token);
      if (session !== null) {
        this.sessions.attach(client, session);
      }
    } catch (error) {
      this.logger.error(`[WS middleware] authentication failed: ${(error as Error).message}`);
    }
  }

  /**
   * Registers an authenticated socket in its user and role rooms, so
   * sendToUser() reaches it even if the client never emits join_room. Gives an
   * unauthenticated one AUTH_TIMEOUT_MS to authenticate through a guarded
   * message, then closes it.
   */
  async handleConnection(client: AuthenticatedSocket): Promise<void> {
    this.logger.log(`Client connected: ${client.id}`);

    client.emit('connected', {
      message: 'Connected to Food Waste WebSocket Server',
      timestamp: new Date(),
      clientId: client.id,
    });

    if (client.isAuthenticated === true) {
      try {
        await this.webSocketService.registerUserSocket(client);
        client.emit('authenticated', { userId: client.userId });
      } catch (error) {
        // join_room registers again, so a failure here costs only the window
        // before the client's first room join.
        this.logger.error(`Registering socket ${client.id} failed: ${(error as Error).message}`);
      }
      return;
    }

    // Only the server decides that a socket is authenticated. The timeout used
    // to be cleared by a client-sent `authenticated` event, which let any
    // client keep an unauthenticated socket open by sending one.
    const timeout = setTimeout(() => {
      if (client.isAuthenticated !== true) {
        this.logger.warn(`Connection timeout for unauthenticated client: ${client.id}`);
        client.emit(WebSocketEvents.ERROR, {
          message: 'Authentication timeout',
          code: 'AUTH_TIMEOUT',
        });
        // `true` closes the underlying transport. The default (false) only
        // sends a Socket.IO namespace DISCONNECT packet and leaves the TCP
        // connection open, so a client that keeps answering Engine.IO pings
        // holds a socket indefinitely despite having failed authentication.
        client.disconnect(true);
      }
    }, AUTH_TIMEOUT_MS);
    client.once('disconnect', () => {
      clearTimeout(timeout);
    });
  }

  handleDisconnect(client: AuthenticatedSocket): void {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage(WebSocketEvents.JOIN_ROOM)
  @UseGuards(WebSocketAuthGuard)
  async handleJoinRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { room: string },
  ): Promise<void> {
    // The guard has established the session (client.isAuthenticated / userId / role).
    // Await registerUserSocket so the user-{id} room join completes before we
    // process any events — eliminates the race condition with Redis adapter.
    await this.webSocketService.registerUserSocket(client);
    this.webSocketService.joinRoom(client, data.room);
    client.emit('room_joined', {
      room: data.room,
      timestamp: new Date(),
    });
  }

  @SubscribeMessage(WebSocketEvents.LEAVE_ROOM)
  @UseGuards(WebSocketAuthGuard)
  handleLeaveRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { room: string },
  ): void {
    this.webSocketService.leaveRoom(client, data.room);
    client.emit('room_left', {
      room: data.room,
      timestamp: new Date(),
    });
  }

  @SubscribeMessage('ping')
  handlePing(@ConnectedSocket() client: Socket): void {
    client.emit('pong', {
      timestamp: new Date(),
      clientId: client.id,
    });
  }

  @SubscribeMessage('get_stats')
  @UseGuards(WebSocketAuthGuard)
  handleGetStats(@ConnectedSocket() client: AuthenticatedSocket): void {
    // Only admins can get connection stats
    if (client.role !== 'admin') {
      client.emit(WebSocketEvents.UNAUTHORIZED, {
        message: 'Admin role required',
      });
      return;
    }

    const stats = this.webSocketService.getConnectionStats();
    client.emit('stats', {
      ...stats,
      timestamp: new Date(),
    });
  }

  @SubscribeMessage('subscribe_location_updates')
  @UseGuards(WebSocketAuthGuard)
  handleSubscribeLocationUpdates(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { latitude: number; longitude: number; radius: number },
  ): void {
    // Create a location-based room for this user
    const locationRoom = `location_${data.latitude}_${data.longitude}_${data.radius}`;
    this.webSocketService.joinRoom(client, locationRoom);

    client.emit('location_subscription_confirmed', {
      room: locationRoom,
      coordinates: [data.longitude, data.latitude],
      radius: data.radius,
      timestamp: new Date(),
    });
  }

  @SubscribeMessage('unsubscribe_location_updates')
  @UseGuards(WebSocketAuthGuard)
  handleUnsubscribeLocationUpdates(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { latitude: number; longitude: number; radius: number },
  ): void {
    const locationRoom = `location_${data.latitude}_${data.longitude}_${data.radius}`;
    this.webSocketService.leaveRoom(client, locationRoom);

    client.emit('location_unsubscription_confirmed', {
      room: locationRoom,
      timestamp: new Date(),
    });
  }
}
