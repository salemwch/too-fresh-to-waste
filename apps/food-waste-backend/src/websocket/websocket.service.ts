import { UserRole } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';

import {
  AuthenticatedSocket,
  WebSocketEventPayload,
  WebSocketEvents,
  WEBSOCKET_ROOMS,
  OrderStatusUpdate,
  OfferUpdate,
  NotificationEvent,
} from './interfaces/websocket.interface';
import type { WebSocketRoom } from './interfaces/websocket.interface';

@Injectable()
export class WebSocketService {
  private readonly logger = new Logger(WebSocketService.name);
  /**
   * Set by the gateway once Socket.IO is up. A process without an HTTP server
   * (scripts such as seed-loadtest, NestFactory.createApplicationContext) never
   * has one, so every emit checks for it.
   */
  private server: Server | undefined;
  private readonly connectedClients = new Map<string, AuthenticatedSocket>();
  private readonly userSockets = new Map<string, Set<string>>(); // userId -> Set of socketIds
  private readonly roomParticipants = new Map<string, Set<string>>(); // room -> Set of socketIds

  setServer(server: Server): void {
    this.server = server;
    this.setupServerListeners(server);
  }

  private setupServerListeners(server: Server): void {
    server.on('connection', (socket: Socket) => {
      this.logger.log(`Client connected: ${socket.id}`);
      // Cast socket to AuthenticatedSocket after authentication
      this.handleConnection(socket as AuthenticatedSocket);
    });
  }

  private handleConnection(socket: AuthenticatedSocket): void {
    // Store connection
    this.connectedClients.set(socket.id, socket);

    // Handle disconnection
    socket.on('disconnect', () => {
      this.handleDisconnection(socket);
    });

    // Handle room joining
    socket.on(WebSocketEvents.JOIN_ROOM, (roomName: string) => {
      this.joinRoom(socket, roomName);
    });

    // Handle room leaving
    socket.on(WebSocketEvents.LEAVE_ROOM, (roomName: string) => {
      this.leaveRoom(socket, roomName);
    });

    // Handle authentication (for late authentication)
    socket.on(WebSocketEvents.AUTHENTICATE, (data: { token: string }) => {
      this.authenticateSocket(socket, data.token);
    });
  }

  private handleDisconnection(socket: AuthenticatedSocket): void {
    this.logger.log(`Client disconnected: ${socket.id}`);

    // Remove from connected clients
    this.connectedClients.delete(socket.id);

    // Remove from user sockets mapping
    if (socket.userId) {
      const userSocketSet = this.userSockets.get(socket.userId);
      if (userSocketSet) {
        userSocketSet.delete(socket.id);
        if (userSocketSet.size === 0) {
          this.userSockets.delete(socket.userId);
        }
      }
    }

    // Remove from all rooms
    for (const [roomName, participants] of this.roomParticipants.entries()) {
      if (participants.has(socket.id)) {
        participants.delete(socket.id);
        if (participants.size === 0) {
          this.roomParticipants.delete(roomName);
        }
      }
    }
  }

  private authenticateSocket(socket: AuthenticatedSocket, _token: string): void {
    // This would typically verify the JWT token
    // For now, we'll assume the guard has already done this
    if (socket.isAuthenticated && socket.userId) {
      // Add to user sockets mapping
      if (!this.userSockets.has(socket.userId)) {
        this.userSockets.set(socket.userId, new Set());
      }
      const userSocketSet = this.userSockets.get(socket.userId);
      if (!userSocketSet) {
        this.logger.warn(`Failed to register socket ${socket.id} for user ${socket.userId}`);
        return;
      }
      userSocketSet.add(socket.id);

      // Join default rooms
      const globalRoom = WEBSOCKET_ROOMS['GLOBAL'];
      if (globalRoom) {
        this.joinRoom(socket, globalRoom.name);
      }
      this.joinRoom(socket, `user-${socket.userId}`);

      // Role-based room joining
      const merchantDashboardRoom = WEBSOCKET_ROOMS['MERCHANT_DASHBOARD'];
      const adminAlertsRoom = WEBSOCKET_ROOMS['ADMIN_ALERTS'];
      if (
        (socket.role === UserRole.MERCHANT || socket.role === UserRole.LOCATION_MANAGER) &&
        merchantDashboardRoom
      ) {
        this.joinRoom(socket, merchantDashboardRoom.name);
      } else if (socket.role === UserRole.ADMIN && adminAlertsRoom) {
        this.joinRoom(socket, adminAlertsRoom.name);
      }

      socket.emit('authenticated', {
        success: true,
        userId: socket.userId,
        role: socket.role,
      });
    }
  }

  /**
   * Register an already-authenticated socket in the userSockets map so that
   * sendToUser() can reach it. Safe to call multiple times (idempotent).
   * Call this from handleJoinRoom (post-guard) to avoid the race condition
   * where the separate 'authenticate' event fires before the guard resolves.
   */
  async registerUserSocket(socket: AuthenticatedSocket): Promise<void> {
    this.logger.log(
      `[registerUserSocket] called — socketId=${socket.id} ` +
        `isAuthenticated=${socket.isAuthenticated} userId=${socket.userId} role=${socket.role}`,
    );

    if (!socket.isAuthenticated || !socket.userId) {
      this.logger.warn(
        `[registerUserSocket] SKIPPED — socket ${socket.id} is not authenticated yet. ` +
          `isAuthenticated=${socket.isAuthenticated} userId=${socket.userId}`,
      );
      return;
    }

    if (!this.userSockets.has(socket.userId)) {
      this.userSockets.set(socket.userId, new Set());
    }
    const userSocketSet = this.userSockets.get(socket.userId);
    if (!userSocketSet) {
      this.logger.warn(
        `Failed to register authenticated socket ${socket.id} for user ${socket.userId}`,
      );
      return;
    }
    userSocketSet.add(socket.id);

    // Await the join so sendToUser() reliably finds the socket in its room.
    // With the Redis adapter in production this is truly async — not awaiting
    // was a race condition where notifications fired before the join completed.
    await socket.join(`user-${socket.userId}`);

    /*
     * Role room, for sendToRole(). Joined here rather than at authentication so
     * that it shares this method's single idempotent registration point — the
     * two rooms can then never disagree about whether a socket is registered.
     *
     * Guarded because `role` is optional on the socket: a socket that
     * authenticated without one must still get its user room, and silently
     * joining `role-undefined` would build a room that some future broadcast
     * could address by accident.
     */
    if (socket.role !== undefined && socket.role !== null) {
      await socket.join(`role-${socket.role}`);
    }

    this.logger.log(
      `[registerUserSocket] SUCCESS — userId=${socket.userId} socketId=${socket.id} role=${socket.role} ` +
        `totalRegisteredUsers=${this.userSockets.size}`,
    );
  }

  joinRoom(socket: AuthenticatedSocket, roomName: string): void {
    const room: WebSocketRoom | undefined = Object.values(WEBSOCKET_ROOMS).find(
      r => r.name === roomName,
    );

    if (!room) {
      socket.emit(WebSocketEvents.ERROR, {
        message: 'Invalid room name',
        room: roomName,
      });
      return;
    }

    // Check authentication requirement
    if (room.requiresAuth && !socket.isAuthenticated) {
      socket.emit(WebSocketEvents.UNAUTHORIZED, {
        message: 'Authentication required to join this room',
        room: roomName,
      });
      return;
    }

    // Check role permissions
    if (room.allowedRoles && !room.allowedRoles.includes(socket.role)) {
      socket.emit(WebSocketEvents.ERROR, {
        message: 'Insufficient permissions for this room',
        room: roomName,
      });
      return;
    }

    // Join the room
    void socket.join(roomName);

    // Track room participants
    if (!this.roomParticipants.has(roomName)) {
      this.roomParticipants.set(roomName, new Set());
    }
    const roomParticipants = this.roomParticipants.get(roomName);
    if (!roomParticipants) {
      this.logger.warn(`Failed to track room participants for ${roomName}`);
      return;
    }
    roomParticipants.add(socket.id);

    this.logger.debug(`Socket ${socket.id} joined room: ${roomName}`);
  }

  leaveRoom(socket: AuthenticatedSocket, roomName: string): void {
    void socket.leave(roomName);

    // Remove from room participants tracking
    const participants = this.roomParticipants.get(roomName);
    if (participants) {
      participants.delete(socket.id);
      if (participants.size === 0) {
        this.roomParticipants.delete(roomName);
      }
    }

    this.logger.debug(`Socket ${socket.id} left room: ${roomName}`);
  }

  // Utility methods for sending events

  /**
   * Send event to a specific user via their personal Socket.IO room (`user-{userId}`).
   *
   * Room membership is set in registerUserSocket() which is called both at
   * connect-time (gateway middleware) and on join_room success. Using the room
   * adapter is more reliable than iterating the userSockets map because it
   * survives reconnects and works correctly with the Redis IO adapter in
   * multi-instance deployments.
   */
  sendToUser(userId: string, event: string, data: unknown): void {
    if (!this.server) {
      this.logger.debug(`[sendToUser] no Socket.IO server in this process; ${event} not sent`);
      return;
    }
    const userRoom = `user-${userId}`;
    const wrappedPayload = this.wrapEventPayload(event, data, userId);

    this.server.to(userRoom).emit(event, wrappedPayload);

    this.logger.log(
      `[sendToUser] event="${event}" → room="${userRoom}" ` +
        `mapRegistered=${this.userSockets.has(userId)}`,
    );
  }

  /**
   * Send event to a specific room
   */
  sendToRoom(roomName: string, event: string, data: unknown): void {
    if (this.server !== null && this.server !== undefined) {
      this.server.to(roomName).emit(event, this.wrapEventPayload(event, data));
      this.logger.debug(`Sent ${event} to room ${roomName}`);
    }
  }

  /**
   * Send event to all connected clients
   */
  broadcast(event: string, data: unknown): void {
    if (this.server !== null && this.server !== undefined) {
      this.server.emit(event, this.wrapEventPayload(event, data));
      this.logger.debug(`Broadcasted ${event} to all clients`);
    }
  }

  /**
   * Send event to every connected user holding a given role.
   *
   * Emits through the `role-{role}` room rather than iterating
   * `connectedClients`. That map only ever holds sockets attached to *this*
   * process, so the previous implementation silently reached one replica's
   * worth of recipients: with N processes behind the load balancer, roughly 1/N
   * of admins and moderators got each alert, and which ones varied per emit.
   * Nothing failed — the message simply never arrived, which is the hardest
   * class of bug to notice in a notification path.
   *
   * `server.to(room)` goes through the Redis adapter, which fans out across
   * every process. Membership is established in registerUserSocket().
   */
  sendToRole(role: UserRole, event: string, data: unknown): void {
    if (this.server === null || this.server === undefined) {
      return;
    }

    /*
     * No per-recipient userId in the payload: one emit now serves many users,
     * so there is no single correct value. sendToUser remains the path for
     * anything that needs the recipient stamped into the envelope.
     */
    this.server.to(`role-${role}`).emit(event, this.wrapEventPayload(event, data));
    this.logger.debug(`Sent ${event} to all users with role ${role}`);
  }

  /**
   * Send order status update to relevant parties
   */
  sendOrderStatusUpdate(update: OrderStatusUpdate): void {
    // Send to customer
    this.sendToUser(update.customerId, WebSocketEvents.ORDER_STATUS_UPDATED, update);

    // Send to merchant
    this.sendToUser(update.merchantId, WebSocketEvents.ORDER_STATUS_UPDATED, update);

    // Send to admin room for monitoring
    const adminAlertsRoom = WEBSOCKET_ROOMS['ADMIN_ALERTS'];
    if (adminAlertsRoom) {
      this.sendToRoom(adminAlertsRoom.name, WebSocketEvents.ORDER_STATUS_UPDATED, update);
    }
  }

  /**
   * Send new nearby offer to consumers in the area
   */
  sendNearbyOfferUpdate(offer: OfferUpdate, userIds: string[]): void {
    for (const userId of userIds) {
      this.sendToUser(userId, WebSocketEvents.OFFER_NEW_NEARBY, offer);
    }
  }

  /**
   * Send notification to specific user
   */
  sendNotification(notification: NotificationEvent): void {
    this.sendToUser(notification.userId, WebSocketEvents.NOTIFICATION_NEW, notification);
  }

  /**
   * Get connection statistics
   */
  getConnectionStats(): {
    totalConnections: number;
    authenticatedConnections: number;
    roomCounts: Record<string, number>;
    userCounts: number;
  } {
    const authenticatedConnections = Array.from(this.connectedClients.values()).filter(
      socket => socket.isAuthenticated,
    ).length;

    const roomCounts: Record<string, number> = {};
    for (const [roomName, participants] of this.roomParticipants.entries()) {
      roomCounts[roomName] = participants.size;
    }

    return {
      totalConnections: this.connectedClients.size,
      authenticatedConnections,
      roomCounts,
      userCounts: this.userSockets.size,
    };
  }

  /** The sockets connected to this process (not the whole cluster). */
  getLocalSockets(): AuthenticatedSocket[] {
    return [...this.connectedClients.values()];
  }

  /**
   * Check if user is online
   */
  isUserOnline(userId: string): boolean {
    const userSocketSet = this.userSockets.get(userId);
    return !!userSocketSet && userSocketSet.size > 0;
  }

  /**
   * Get online users in a specific room
   */
  getRoomParticipants(roomName: string): string[] {
    const participants = this.roomParticipants.get(roomName);
    if (!participants) {
      return [];
    }

    return Array.from(participants)
      .map(socketId => this.connectedClients.get(socketId))
      .flatMap(socket => (socket?.userId ? [socket.userId] : []));
  }

  private wrapEventPayload(event: string, data: unknown, userId?: string): WebSocketEventPayload {
    return {
      event,
      data,
      timestamp: new Date(),
      ...(userId !== undefined && { userId }),
      metadata: {
        server: 'food-waste-api',
        version: '1.0.0',
      },
    };
  }
}
