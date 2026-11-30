/**
 * `POST /enterprise/inquiry` (real MongoDB, HTTP).
 *
 * The /companies form leaves phone optional on purpose, but the DTO and the
 * schema both required it, so every inquiry sent without a number answered
 * 400 and the lead was lost (found 2026-11-03). The team email also printed
 * whatever was typed straight into its HTML.
 */

import type { INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EmailService } from '../../email/email.service';
import { EnterpriseController } from '../enterprise.controller';
import { EnterpriseService } from '../enterprise.service';
import {
  EnterpriseInquiry,
  EnterpriseInquirySchema,
  type EnterpriseInquiryDocument,
} from '../schemas/enterprise-inquiry.schema';

const MONGO_URI = requireMongoTestUri();

const LEAD = {
  companyName: 'Groupe El Yasmine',
  email: 'salma@elyasmine.tn',
  firstName: 'Salma',
  lastName: 'Ben Ali',
};

interface SentEmail {
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

describe('POST /enterprise/inquiry (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let model: Model<EnterpriseInquiryDocument>;
  let app: INestApplication;
  let base: string;
  const sendEmail = jest.fn<Promise<void>, [SentEmail]>();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `enterprise_inquiry_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    model = connection.model(
      EnterpriseInquiry.name,
      EnterpriseInquirySchema,
    ) as unknown as Model<EnterpriseInquiryDocument>;

    const moduleRef = await Test.createTestingModule({
      controllers: [EnterpriseController],
      providers: [
        EnterpriseService,
        { provide: getModelToken(EnterpriseInquiry.name), useValue: model },
        { provide: EmailService, useValue: { sendEmail } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await model.deleteMany({});
    sendEmail.mockReset();
    sendEmail.mockResolvedValue(undefined);
  });

  async function post(body: Record<string, unknown>): Promise<Response> {
    const res = await fetch(`${base}/enterprise/inquiry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res;
  }

  /** The team email is fire-and-forget: wait (bounded) for it. */
  async function sentEmail(): Promise<SentEmail> {
    for (let i = 0; i < 300 && sendEmail.mock.calls.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const call = sendEmail.mock.calls[0];
    if (!call) {
      throw new Error('no team email was sent');
    }
    return call[0];
  }

  it.each([
    ['no phone field', LEAD],
    ['an empty phone', { ...LEAD, phone: '' }],
    ['a blank phone', { ...LEAD, phone: '   ' }],
  ])(
    'accepts an inquiry with %s, stores it and emails the team without a phone line',
    async (_, body) => {
      const res = await post(body);

      expect(res.status).toBe(200);
      const stored = await model.find({}).lean();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        companyName: LEAD.companyName,
        email: LEAD.email,
        phone: '',
      });

      const mail = await sentEmail();
      expect(mail.subject).toBe(`New enterprise inquiry - ${LEAD.companyName}`);
      // No phone and no message: neither line, nothing left in their place
      // (every line after the title; empty lines are dropped).
      expect(mail.text.split('\n').slice(1)).toEqual([
        `Company: ${LEAD.companyName}`,
        `Name: ${LEAD.firstName} ${LEAD.lastName}`,
        `Email: ${LEAD.email}`,
        'Reply within 24 hours.',
      ]);
      expect(mail.html).not.toMatch(/undefined/);
      expect(mail.html).not.toMatch(/>Phone</);
      expect(mail.html).not.toMatch(/>Message</);
      expect(mail.html).toContain(`>${LEAD.email}</a> to follow up within 24 hours.`);
      expect(mail.html).toMatch(/<\/tr>\s*<\/table>/);
    },
  );

  it('emails the team with the company contact as Reply-To, so Reply answers them', async () => {
    const res = await post(LEAD);

    expect(res.status).toBe(200);
    const mail = await sentEmail();
    expect(mail.replyTo).toBe(LEAD.email);
  });

  it('stores a phone sent as null as an empty string, and emails no phone line', async () => {
    // IsOptional lets null through; creating from the raw body stored null.
    const res = await post({ ...LEAD, phone: null });

    expect(res.status).toBe(200);
    const raw = await model.collection.findOne({});
    expect(raw?.['phone']).toBe('');
    const mail = await sentEmail();
    expect(mail.text).not.toMatch(/Phone:/);
    expect(mail.html).not.toMatch(/or call/);
  });

  it('keeps the phone when one is given, trimmed, in the record and the email', async () => {
    const res = await post({ ...LEAD, phone: '  +216 71 000 000 ' });

    expect(res.status).toBe(200);
    expect((await model.findOne({}).lean())?.phone).toBe('+216 71 000 000');
    const mail = await sentEmail();
    expect(mail.text).toContain('Email: salma@elyasmine.tn\nPhone: +216 71 000 000\n');
    expect(mail.html).toMatch(/>Phone<\/td><td[^>]*>\+216 71 000 000<\/td>/);
    expect(mail.html).toContain('or call <strong>+216 71 000 000</strong>');
  });

  it('still refuses an inquiry missing a required field, and stores nothing', async () => {
    const res = await post({ ...LEAD, companyName: '' });

    expect(res.status).toBe(400);
    expect(await model.countDocuments({})).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('refuses a phone longer than 30 characters', async () => {
    const res = await post({ ...LEAD, phone: '1'.repeat(31) });

    expect(res.status).toBe(400);
    expect(await model.countDocuments({})).toBe(0);
  });

  it('escapes what was typed before it goes into the email HTML', async () => {
    const res = await post({ ...LEAD, companyName: 'Tom & "Jerry"', message: 'a < b' });

    expect(res.status).toBe(200);
    const mail = await sentEmail();
    expect(mail.html).toContain('Tom &amp; &quot;Jerry&quot;');
    expect(mail.html).toContain('a &lt; b');
    expect(mail.text).toContain('Company: Tom & "Jerry"');
  });

  it('escapes the name, the email and the phone too, everywhere they appear in the HTML', async () => {
    // `'` and `&` are valid in an email local part, so a valid address can carry them.
    const res = await post({
      ...LEAD,
      firstName: '<i>Salma</i>',
      lastName: '"Ben" & Ali',
      email: "o'brien&co@example.com",
      phone: '<b>71</b>',
    });

    expect(res.status).toBe(200);
    const mail = await sentEmail();
    expect(mail.html).toContain('&lt;i&gt;Salma&lt;/i&gt; &quot;Ben&quot; &amp; Ali');
    expect(mail.html).toContain('mailto:o&#39;brien&amp;co@example.com');
    expect(mail.html).toContain('or call <strong>&lt;b&gt;71&lt;/b&gt;</strong>');
    expect(mail.html).not.toContain('<i>Salma</i>');
    expect(mail.html).not.toContain('<b>71</b>');
    expect(mail.html).not.toContain("o'brien&co");
  });

  it('keeps the line breaks of a multi-line message in the email HTML, escaped', async () => {
    const res = await post({ ...LEAD, message: 'Hello\nWe have <3 sites\r\nThanks' });

    expect(res.status).toBe(200);
    const mail = await sentEmail();
    expect(mail.html).toContain('Hello<br />We have &lt;3 sites<br />Thanks');
    expect(mail.text).toContain('Message: Hello\nWe have <3 sites');
  });
});
