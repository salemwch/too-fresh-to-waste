/**
 * The launch-list confirmation email, against a real MongoDB.
 *
 * WaitlistEmail is the sixth transactional template, and the only one sent by
 * something other than EmailService's own helpers: WaitlistService renders it
 * after storing the sign-up. No test rendered it (review of audit F-15) - the
 * public controller suite swaps WaitlistService for a stub - so a template
 * that threw, or a duplicate check that let a second email out, would have
 * passed everything.
 *
 * Real: MongoDB (the duplicate check is a query), the template, the renderer
 * and EmailService. Replaced: only the HTTP call to Resend.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import mongoose, { Connection, Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EmailService } from '../../email/email.service';
import {
  WaitlistEntry,
  WaitlistEntrySchema,
  type WaitlistEntryDocument,
} from '../schemas/waitlist-entry.schema';
import type { SubscribeWaitlistDto } from '../dto/subscribe-waitlist.dto';
import { WaitlistController } from '../waitlist.controller';
import { WaitlistService } from '../waitlist.service';

const MONGO_URI = requireMongoTestUri();

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
};

/** The confirmation is fire-and-forget: wait (bounded) for the POST to happen. */
async function untilCalled(mock: jest.Mock, times = 1): Promise<void> {
  for (let i = 0; i < 300 && mock.mock.calls.length < times; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

interface SentPayload {
  to: string[];
  subject: string;
  html: string;
  text?: string;
}

describe('WaitlistService confirmation email (real MongoDB)', () => {
  let connection: Connection;
  let model: Model<WaitlistEntryDocument>;
  let service: WaitlistService;
  let post: jest.Mock;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `waitlist_confirmation_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    model = connection.model(
      WaitlistEntry.name,
      WaitlistEntrySchema,
    ) as unknown as Model<WaitlistEntryDocument>;
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await model.deleteMany({});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    post = jest.fn().mockResolvedValue({ data: { id: 'msg_1' } });
    jest.spyOn(axios, 'create').mockReturnValue({ post } as unknown as AxiosInstance);

    const config = { get: (key: string, fallback?: string) => CONFIG[key] ?? fallback };
    service = new WaitlistService(model, new EmailService(config as unknown as ConfigService));
  });

  const lastMail = (): SentPayload => {
    const call = post.mock.calls.at(-1) as [string, SentPayload] | undefined;
    if (!call) {
      throw new Error('no email was sent');
    }
    return call[1];
  };

  it('stores the sign-up once and sends one rendered confirmation', async () => {
    await service.subscribe('  Amira@Example.TN ');
    await untilCalled(post);

    const rows = await model.find({}).lean().exec();
    expect(rows.map(r => r.email)).toEqual(['amira@example.tn']);
    expect(post).toHaveBeenCalledTimes(1);
    const mail = lastMail();
    expect(mail.to).toEqual(['amira@example.tn']);
    expect(mail.subject).toBe("You're on the launch list! 🚀 Too Fresh To Waste");
    expect(mail.html).toMatch(/^<!DOCTYPE html/);
    expect(mail.html.replace(/<!-- -->/g, '')).toContain('Registered email: amira@example.tn');
    expect(mail.text).toContain("You'll receive an email the moment the app is live.");
  });

  // The email once promised "June 6, 2026" and kept promising it after the
  // day had passed. A launch date belongs in the email only when one is set.
  const NO_DATE = /\b20\d{2}\b|June|juin|جوان/;

  it.each([
    [
      'an Arabic page',
      'ar-TN,ar;q=0.9,en;q=0.5',
      'أنت على قائمة الإطلاق! 🚀 Too Fresh To Waste',
      ['lang="ar"', 'dir="rtl"'],
    ],
    [
      'a French page',
      'fr',
      'Vous êtes sur la liste de lancement ! 🚀 Too Fresh To Waste',
      ['lang="fr"', 'dir="ltr"'],
    ],
    [
      'a language we do not write in',
      'de-DE',
      "You're on the launch list! 🚀 Too Fresh To Waste",
      ['lang="en"', 'dir="ltr"'],
    ],
  ])(
    'writes the confirmation for %s in its language, from the request header',
    async (_label, header, subject, attrs) => {
      const controller = new WaitlistController(service);

      await controller.subscribe({ email: 'salma@example.tn' } as SubscribeWaitlistDto, header);
      await untilCalled(post);

      expect(lastMail().subject).toBe(subject);
      for (const attr of attrs) {
        expect(lastMail().html).toContain(attr);
      }
      expect(lastMail().html).toContain('salma@example.tn');
      expect(lastMail().html.replace(/<!-- -->/g, '')).not.toMatch(NO_DATE);
      expect(lastMail().text).not.toMatch(NO_DATE);
    },
  );

  it('sends nothing for an address already on the list, in any case', async () => {
    await service.subscribe('amira@example.tn');
    await untilCalled(post);

    await service.subscribe('AMIRA@example.tn');
    // Give a wrongly sent second email the same chance to go out.
    await new Promise(resolve => setImmediate(resolve));

    expect(post).toHaveBeenCalledTimes(1);
    expect(await model.countDocuments({}).exec()).toBe(1);
  });

  it('keeps the sign-up when the email cannot be delivered', async () => {
    post.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 422'), {
        isAxiosError: true,
        response: { status: 422 },
      }),
    );

    await expect(service.subscribe('new@example.tn')).resolves.toBeUndefined();
    await untilCalled(post);

    expect(await model.countDocuments({ email: 'new@example.tn' }).exec()).toBe(1);
  });
});
