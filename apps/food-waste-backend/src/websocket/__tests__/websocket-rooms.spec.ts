import { UserRole, WEBSOCKET_ROOMS, WebSocketEvents } from '@foodwaste/shared';

import type { AuthenticatedSocket } from '../interfaces/websocket.interface';
import { WebSocketService } from '../websocket.service';

/**
 * Room authorisation (audit F-26). `joinRoom` enforces only what a room
 * declares, and `admin_alerts` and `merchant_dashboard` used to declare no
 * roles, so any signed-in user could join either.
 */
function socketFor(role: UserRole | undefined, isAuthenticated = true) {
  const rooms = new Set<string>(['socket-id']);
  const emitted: Array<[string, unknown]> = [];
  const socket = {
    id: 'socket-id',
    rooms,
    emitted,
    role,
    isAuthenticated,
    userId: isAuthenticated ? 'user-1' : undefined,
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
  };
  return socket as unknown as AuthenticatedSocket & typeof socket;
}

describe('WebSocketService.joinRoom room authorisation', () => {
  const service = new WebSocketService();
  const ADMIN_ALERTS = WEBSOCKET_ROOMS.ADMIN_ALERTS.name;
  const MERCHANT_DASHBOARD = WEBSOCKET_ROOMS.MERCHANT_DASHBOARD.name;

  // Every role against every restricted room, so widening a list fails here
  // as surely as narrowing it. The web merchant layout admits the same two
  // roles (RoleGuard in merchant-layout-shell.tsx).
  describe.each<[string, readonly UserRole[]]>([
    [ADMIN_ALERTS, [UserRole.ADMIN]],
    [MERCHANT_DASHBOARD, [UserRole.MERCHANT, UserRole.LOCATION_MANAGER]],
  ])('%s', (room, allowed) => {
    it.each(Object.values(UserRole))('decides for a %s', role => {
      const socket = socketFor(role);
      service.joinRoom(socket, room);
      if (allowed.includes(role)) {
        expect(socket.rooms.has(room)).toBe(true);
      } else {
        expect(socket.rooms.has(room)).toBe(false);
        expect(socket.emitted).toContainEqual([
          WebSocketEvents.ERROR,
          { message: 'Insufficient permissions for this room', room },
        ]);
      }
    });
  });

  it('refuses an unauthenticated socket a room that requires authentication', () => {
    const socket = socketFor(undefined, false);
    service.joinRoom(socket, WEBSOCKET_ROOMS.ORDER_UPDATES.name);
    expect(socket.rooms.has(WEBSOCKET_ROOMS.ORDER_UPDATES.name)).toBe(false);
  });

  it('lets an unauthenticated socket join the public global room', () => {
    const socket = socketFor(undefined, false);
    service.joinRoom(socket, WEBSOCKET_ROOMS.GLOBAL.name);
    expect(socket.rooms.has(WEBSOCKET_ROOMS.GLOBAL.name)).toBe(true);
  });

  it('refuses a room name that is not declared, such as another user room', () => {
    const socket = socketFor(UserRole.ADMIN);
    service.joinRoom(socket, 'user-someone-else');
    expect(socket.rooms.has('user-someone-else')).toBe(false);
  });
});
