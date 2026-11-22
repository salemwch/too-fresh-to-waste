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

  it('refuses a trigger outside the list with 400, and sends nothing', async () => {
    role = UserRole.ADMIN;

    const reply = await post('/notifications/trigger/not_a_trigger', { userId: recipient });

    expect(reply.status).toBe(400);
    expect(senders.sendTriggeredNotification).not.toHaveBeenCalled();
  });
});
