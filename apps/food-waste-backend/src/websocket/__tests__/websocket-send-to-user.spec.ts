/**
 * WebSocketService.sendToUser with and without a Socket.IO server.
 *
 * A process without an HTTP server never gets one (scripts that boot Nest with
 * createApplicationContext, such as seed-loadtest). sendToUser read
 * `this.server.to(...)` unguarded, so every order the seed created logged
 * "Merchant notification failed ... Cannot read properties of undefined
 * (reading 'to')", while sendToRoom and broadcast already checked. In the API
 * process the gateway sets the server and the event goes out (verified in the
 * docker stack's logs during the 2026-10-17 k6 run).
 */

import type { Server } from 'socket.io';

import { WebSocketService } from '../websocket.service';

const fakeServer = () => {
  const emitted: Array<{ room: string; event: string; data: unknown }> = [];
  const server = {
    on: jest.fn(),
    to: (room: string) => ({
      emit: (event: string, data: unknown) => {
        emitted.push({ room, event, data });
        return true;
      },
    }),
  };
  return { server: server as unknown as Server, emitted };
};

describe('WebSocketService.sendToUser', () => {
  it('sends nothing, and does not throw, in a process with no Socket.IO server', () => {
    const service = new WebSocketService();

    expect(() => service.sendToUser('user-1', 'order:new', { orderId: 'o-1' })).not.toThrow();
  });

  it("sends to the user's own room once the gateway has set the server", () => {
    const service = new WebSocketService();
    const { server, emitted } = fakeServer();
    service.setServer(server);

    service.sendToUser('user-1', 'order:new', { orderId: 'o-1' });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ room: 'user-user-1', event: 'order:new' });
  });
});
