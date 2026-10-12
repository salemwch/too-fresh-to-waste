/**
 * Socket.IO Client Service — Singleton
 * Manages a single WebSocket connection for real-time updates.
 *
 * Usage:
 *   socketService.connect();
 *   socketService.on('community:bag_updated', handler);
 *   socketService.disconnect();
 *
 * The server authenticates every socket against the signed-in account and its
 * session, and closes one that has none. This client used to send no token, so
 * the server treated it as anonymous, refused its `join_room`, and closed it
 * after 30 seconds: mobile real-time never worked. It now presents the access
 * token from the Keychain on every connection attempt.
 */

import { SOCKET_CLOSE_CODES, WebSocketEvents, socketReconnectDelayMs } from '@foodwaste/shared';
import { io } from 'socket.io-client';

import { environment } from '@/config/environment';
import { SecureStorage } from '@/services/SecureStorage';
import { Logger } from '@/utils/logger';

import type { Socket } from 'socket.io-client';

const MAX_RECONNECT_ATTEMPTS = 10;
const RECONNECT_DELAY_MS = 2000;

type Handler = (...args: unknown[]) => void;

export class SocketService {
  private socket: Socket | null = null;

  /**
   * Subscribers live here, not on the socket, and are attached to each socket
   * this service creates. `on()` used to attach to the current socket only, so
   * a screen that subscribed before `connect()`, or before a sign-out and
   * sign-in created a new socket, was silently left without events.
   */
  private readonly listeners = new Map<string, Set<Handler>>();

  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private closeCode: string | undefined;

  /** Connect to the WebSocket server and join the global room. */
  connect(): void {
    if (this.socket !== null) {
      if (this.socket.connected !== true) {
        this.socket.connect();
      }
      Logger.debug('[SocketService] Already connected');
      return;
    }

    const url = environment.api.websocketUrl;
    Logger.info('[SocketService] Connecting', { url });

    const socket = io(url, {
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: MAX_RECONNECT_ATTEMPTS,
      reconnectionDelay: RECONNECT_DELAY_MS,
      autoConnect: true,
      // Called on every connection attempt, so a reconnect presents the token
      // the app holds now (the session timer refreshes it), not the one it
      // held when this socket was created.
      auth: callback => {
        SecureStorage.getAccessToken().then(
          token => {
            callback(token !== null && token !== '' ? { token } : {});
          },
          () => {
            callback({});
          },
        );
      },
    });
    this.socket = socket;

    for (const [event, handlers] of this.listeners) {
      for (const handler of handlers) {
        socket.on(event, handler);
      }
    }

    socket.on('connect', () => {
      Logger.info('[SocketService] Connected', { id: socket.id });
      this.attempt = 0;
      this.closeCode = undefined;
      // Join global room for public broadcasts (community goal, etc.)
      socket.emit(WebSocketEvents.JOIN_ROOM, { room: 'global' });
    });

    const rememberCloseCode = (notice: unknown) => {
      const code = (notice as { code?: unknown } | null)?.code;
      if (typeof code === 'string') {
        this.closeCode = code;
      }
    };
    socket.on(WebSocketEvents.UNAUTHORIZED, rememberCloseCode);
    socket.on(WebSocketEvents.ERROR, rememberCloseCode);

    socket.on('disconnect', (reason: string) => {
      Logger.warn('[SocketService] Disconnected', { reason });
      // Socket.IO retries a dropped transport by itself, but a disconnect the
      // server initiated is final unless the client reconnects.
      if (reason !== 'io server disconnect' || this.socket !== socket) {
        return;
      }
      if (this.closeCode === SOCKET_CLOSE_CODES.SESSION_REVOKED) {
        // The account or this session no longer authenticates. The next API
        // call fails its refresh and signs the user out, which disconnects
        // this service; reconnecting would only be refused again.
        Logger.warn('[SocketService] Session ended by the server; not reconnecting');
        return;
      }
      this.scheduleReconnect(socket);
    });

    socket.on('connect_error', (error: Error) => {
      Logger.warn('[SocketService] Connection error', { message: error.message });
    });
  }

  /** Subscribe to a typed event, on this socket and on any later one. */
  on<T = unknown>(event: string, callback: (data: T) => void): void {
    const handler = callback as Handler;
    let handlers = this.listeners.get(event);
    if (handlers === undefined) {
      handlers = new Set();
      this.listeners.set(event, handlers);
    }
    handlers.add(handler);
    this.socket?.on(event, handler);
  }

  /** Unsubscribe one handler, or every subscriber of an event. */
  off(event: string, callback?: (...args: unknown[]) => void): void {
    const handlers = this.listeners.get(event);
    if (callback !== undefined) {
      handlers?.delete(callback);
      this.socket?.off(event, callback);
      return;
    }
    // Only the subscribers' handlers: this service's own (reconnect, room
    // join) must survive an off() from a screen.
    for (const handler of handlers ?? []) {
      this.socket?.off(event, handler);
    }
    this.listeners.delete(event);
  }

  /** Disconnect and clean up. Subscribers stay registered for the next connect. */
  disconnect(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.attempt = 0;
    this.closeCode = undefined;
    if (this.socket) {
      Logger.info('[SocketService] Disconnecting');
      const socket = this.socket;
      this.socket = null;
      socket.disconnect();
    }
  }

  /** Whether the socket is currently connected. */
  get isConnected(): boolean {
    return this.socket?.connected ?? false;
  }

  private scheduleReconnect(socket: Socket): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
    }
    const delay = socketReconnectDelayMs(this.attempt);
    this.attempt += 1;
    this.closeCode = undefined;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.socket === socket) {
        socket.connect();
      }
    }, delay);
  }
}

/** Singleton instance */
export const socketService = new SocketService();
