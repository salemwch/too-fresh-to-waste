/**
 * Career applications against a real MongoDB.
 *
 * Real: MongoDB (the schema's validation, defaults and TTL index), the
 * service, the controller and EmailService. Replaced: only the HTTP call to
 * the mail provider.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import mongoose, { Connection, Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EmailService } from '../../email/email.service';
import { CareersController } from '../careers.controller';
import { CareersService } from '../careers.service';
import type { CreateCareerApplicationDto } from '../dto/create-career-application.dto';
import {
  CAREER_APPLICATION_RETENTION_SECONDS,
  CareerApplication,
  CareerApplicationSchema,
  type CareerApplicationDocument,
} from '../schemas/career-application.schema';

const MONGO_URI = requireMongoTestUri();

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
};

const application: CreateCareerApplicationDto = {
  name: 'Amira Ben Salah',
  email: 'amira@example.com',
  position: 'frontend',
  letter: 'I have built React Native apps for three years and I care about food waste.',
  consent: true,
  locale: 'ar',
};

describe('Career applications (real MongoDB)', () => {
  let connection: Connection;
  let model: Model<CareerApplicationDocument>;
  let controller: CareersController;
  let post: jest.Mock;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `career_applications_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    model = connection.model(
      CareerApplication.name,
      CareerApplicationSchema,
    ) as unknown as Model<CareerApplicationDocument>;
    await model.syncIndexes();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await model.deleteMany({});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    post = jest.fn().mockResolvedValue({ data: { id: 'msg_1' } });
    jest.spyOn(axios, 'create').mockReturnValue({ post } as unknown as AxiosInstance);

    const config = { get: (key: string, fallback?: string) => CONFIG[key] ?? fallback };
    const email = new EmailService(config as unknown as ConfigService);
    controller = new CareersController(new CareersService(model, email));
  });

  it('stores one application, unread, and tells the team', async () => {
    await expect(controller.apply(application)).resolves.toEqual({ received: true });

    const rows = await model.find({}).lean().exec();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      email: 'amira@example.com',
      position: 'frontend',
      locale: 'ar',
      status: 'new',
      phone: '',
      profileUrl: '',
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('asks the mail provider to send replies to the applicant, not to our own address', async () => {
    await controller.apply(application);

    const [, payload] = post.mock.calls[0] as [string, { from: string; reply_to?: string }];
    expect(payload.reply_to).toBe('amira@example.com');
    // From stays our own domain: sending as the applicant's domain would fail DMARC.
    expect(payload.from).toContain('no-reply@toofreshtowaste.com');
  });

  it('answers a filled honeypot exactly like a real application, and stores nothing', async () => {
    await expect(
      controller.apply({ ...application, website: 'http://spam.example' }),
    ).resolves.toEqual({ received: true });

    expect(await model.countDocuments({})).toBe(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps the application when the mail provider is down', async () => {
    post.mockRejectedValueOnce(new Error('provider down'));

    await expect(controller.apply(application)).resolves.toEqual({ received: true });
    expect(await model.countDocuments({})).toBe(1);
  });

  it('expires applications a year after they arrive', async () => {
    const indexes = await model.collection.indexes();
    const ttl = indexes.find(index => index.name === 'career_application_ttl');

    expect(ttl?.key).toEqual({ createdAt: 1 });
    expect(ttl?.expireAfterSeconds).toBe(CAREER_APPLICATION_RETENTION_SECONDS);
  });
});
