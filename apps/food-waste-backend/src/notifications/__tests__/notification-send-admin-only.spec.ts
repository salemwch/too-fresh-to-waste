/**
 * The notification send routes are for admins only, over real HTTP.
 *
 * `POST notifications/send`, `send/bulk` and `trigger/:trigger` send whatever
 * the body says to whichever user it names. Before this they asked only for a
 * session, so any signed-in consumer or merchant could push, email or text any
 * user. No app calls them (owner decision 2026-10-25: admin-only).
 *
 * The routes run through the real controller, guard, validation pipe, filter
 * and envelope; only the sign-in (a fixed caller) and the senders are stand-ins,
 * so a refused call is proved to send nothing.
 */

import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { NotificationsController } from '../controllers/notifications.controller';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { NotificationService } from '../services/notification.service';

type Json = Record<string, unknown>;

const recipient = new Types.ObjectId().toHexString();
const notice: Json = {
  type: 'push',
  trigger: 'order_confirmed',
  target: { userId: recipient },
  payload: { title: 'Your order', body: 'It is ready' },
};

/** Each send route, with a body that passes validation. */
const SEND_ROUTES: ReadonlyArray<{ path: string; body: unknown; sender: keyof Senders }> = [
  { path: '/notifications/send', body: notice, sender: 'sendNotification' },
  { path: '/notifications/send/bulk', body: [notice], sender: 'sendBulkNotification' },
  {
    path: '/notifications/trigger/order_confirmed',
    body: { userId: recipient },
    sender: 'sendTriggeredNotification',
  },
];

interface Senders {
  sendNotification: jest.Mock;
  sendBulkNotification: jest.Mock;
  sendTriggeredNotification: jest.Mock;
}

describe('Notification send routes are admin-only (HTTP)', () => {
  let app: INestApplication;
  let base: string;
  let role: UserRole;
  const senders: Senders = {
    sendNotification: jest.fn(),
    sendBulkNotification: jest.fn(),
    sendTriggeredNotification: jest.fn(),
  };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: new Types.ObjectId().toHexString(), email: 'caller@test.tn', role };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [
        { provide: NotificationService, useValue: senders },
        { provide: NotificationPreferencesService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  beforeEach(() => {
    senders.sendNotification.mockReset().mockResolvedValue({ success: true });
    senders.sendBulkNotification.mockReset().mockResolvedValue([{ success: true }]);
    senders.sendTriggeredNotification.mockReset().mockResolvedValue([{ success: true }]);
  });

  afterAll(async () => {
    await app.close();
  });

  const post = async (path: string, body: unknown): Promise<{ status: number; json: Json }> => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as Json;
    return { status: res.status, json };
  };

  describe.each(SEND_ROUTES)('POST $path', ({ path, body, sender }) => {
    it.each([UserRole.CONSUMER, UserRole.MERCHANT, UserRole.MODERATOR])(
      'a %s is refused with ADMIN_REQUIRED, and nothing is sent',
      async caller => {
        role = caller;

        const reply = await post(path, body);

        expect(reply.status).toBe(403);
        expect(reply.json['code']).toBe('ADMIN_REQUIRED');
        expect(senders[sender]).not.toHaveBeenCalled();
      },
    );

    it('an admin sends it', async () => {
      role = UserRole.ADMIN;

      const reply = await post(path, body);

      expect(reply.status).toBe(201);
      expect(senders[sender]).toHaveBeenCalledTimes(1);
    });
  });

  // Owner, 2026-11-22: several people are one send each, through each one's
  // switches; a target the server cannot resolve to people is refused.
  describe('targets', () => {
    const id = (): string => new Types.ObjectId().toHexString();
    const sentTargets = (): unknown[] =>
      (senders.sendBulkNotification.mock.calls[0]?.[0] as Array<{ target: unknown }>).map(
        request => request.target,
      );

    beforeEach(() => {
      role = UserRole.ADMIN;
    });

    it('userIds on /send become one send per person, each named alone, once', async () => {
      const [a, b] = [id(), id()];
      senders.sendBulkNotification.mockResolvedValue([{ success: true }, { success: true }]);

      const reply = await post('/notifications/send', {
        ...notice,
        target: { userId: a, userIds: [a, b], establishmentId: 'e1' },
      });

      expect(reply.status).toBe(201);
      expect(senders.sendNotification).not.toHaveBeenCalled();
      expect(sentTargets()).toEqual([
        { userId: a, establishmentId: 'e1' },
        { userId: b, establishmentId: 'e1' },
      ]);
      expect(reply.json['data']).toMatchObject({ success: true });
    });

    it('/send answers not successful, with the first error, when one person was not sent', async () => {
      senders.sendBulkNotification.mockResolvedValue([
        { success: true },
        { success: false, error: 'Blocked by user preferences' },
      ]);

      const reply = await post('/notifications/send', {
        ...notice,
        target: { userIds: [id(), id()] },
      });

      expect(reply.json['data']).toMatchObject({
        success: false,
        error: 'Blocked by user preferences',
        results: [{ success: true }, { success: false }],
      });
    });

    it('userIds in /send/bulk are split per person too', async () => {
      const [a, b] = [id(), id()];

      await post('/notifications/send/bulk', [notice, { ...notice, target: { userIds: [a, b] } }]);

      expect(sentTargets()).toEqual([{ userId: recipient }, { userId: a }, { userId: b }]);
    });

    it.each([
      ['segment', { segment: 'all' }],
      ['location', { location: { latitude: 36.8, longitude: 10.2, radius: 5 } }],
      ['a userIds entry that is not an id', { userIds: ['not-an-id'] }],
      ['more than 500 userIds', { userIds: Array.from({ length: 501 }, id) }],
    ])('refuses %s with 400, and sends nothing', async (_name, target) => {
      const reply = await post('/notifications/send', { ...notice, target });

      expect(reply.status).toBe(400);
      expect(senders.sendNotification).not.toHaveBeenCalled();
      expect(senders.sendBulkNotification).not.toHaveBeenCalled();
    });

    it('the same id written in two cases is one person', async () => {
      const a = id();

      await post('/notifications/send', {
        ...notice,
        target: { userId: a, userIds: [a.toUpperCase()] },
      });

      expect(senders.sendNotification).toHaveBeenCalledTimes(1);
      expect(senders.sendBulkNotification).not.toHaveBeenCalled();
    });

    it('more than 500 people answers BULK_TOO_LARGE', async () => {
      const entry = { ...notice, target: { userIds: Array.from({ length: 300 }, id) } };

      const reply = await post('/notifications/send/bulk', [entry, entry]);

      expect(reply.json['code']).toBe('BULK_TOO_LARGE');
    });

    // The global pipe does not look inside an array: each bulk item is validated on its own.
    it.each([
      ['userIds that is a string', [{ ...notice, target: { userIds: 'abc' } }]],
      [
        'an item with no target',
        [{ type: 'push', trigger: 'order_confirmed', payload: notice['payload'] }],
      ],
      ['an item with a null target', [{ ...notice, target: null }]],
      ['an item with segment', [{ ...notice, target: { segment: 'all' } }]],
      ['a body that is not an array', notice],
    ])('a bulk request with %s is refused with 400, and sends nothing', async (_name, body) => {
      const reply = await post('/notifications/send/bulk', body);

      expect(reply.status).toBe(400);
      expect(senders.sendBulkNotification).not.toHaveBeenCalled();
    });

    it.each([
      ['a null target', { overrides: { target: null } }],
      ['userIds that is a string', { overrides: { target: { userIds: 'abc' } } }],
      ['a target with segment', { overrides: { target: { segment: 'all' } } }],
      ['a userId that is not an id', { userId: 'nobody' }],
      ['an unknown field', { audience: 'everyone' }],
    ])('a trigger body with %s is refused with 400, and sends nothing', async (_name, body) => {
      const reply = await post('/notifications/trigger/order_confirmed', body);

      expect(reply.status).toBe(400);
      expect(senders.sendTriggeredNotification).not.toHaveBeenCalled();
    });

    it('exactly 500 people are sent', async () => {
      const reply = await post('/notifications/send', {
        ...notice,
        target: { userIds: Array.from({ length: 500 }, id) },
      });

      expect(reply.status).toBe(201);
      expect(sentTargets()).toHaveLength(500);
    });

    it('a bulk request reaching more than 500 people in all is refused, and sends nothing', async () => {
      const entry = { ...notice, target: { userIds: Array.from({ length: 300 }, id) } };

      const reply = await post('/notifications/send/bulk', [entry, entry]);

      expect(reply.status).toBe(400);
      expect(senders.sendBulkNotification).not.toHaveBeenCalled();
    });

    it('a trigger override without a target is sent as the trigger names it', async () => {
      const reply = await post('/notifications/trigger/order_confirmed', {
        userId: recipient,
        overrides: { priority: 'high' },
      });

      expect(reply.status).toBe(201);
      expect(senders.sendTriggeredNotification).toHaveBeenCalledTimes(1);
    });

    it('a trigger override naming more than 500 people is refused, and sends nothing', async () => {
      const reply = await post('/notifications/trigger/order_confirmed', {
        overrides: { target: { userIds: Array.from({ length: 501 }, id) } },
      });

      expect(reply.status).toBe(400);
      expect(senders.sendTriggeredNotification).not.toHaveBeenCalled();
    });
  });

  it('refuses a trigger outside the list with 400, and sends nothing', async () => {
    role = UserRole.ADMIN;

    const reply = await post('/notifications/trigger/not_a_trigger', { userId: recipient });

    expect(reply.status).toBe(400);
    expect(senders.sendTriggeredNotification).not.toHaveBeenCalled();
  });
});
