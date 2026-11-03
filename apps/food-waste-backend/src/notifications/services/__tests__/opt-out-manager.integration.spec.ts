/**
 * SMS opt-out and opt-in clear the other side's date (real MongoDB).
 *
 * Both wrote the date to clear as `field: undefined`, which Mongoose drops from
 * an update (found by the `wfa-mongoose-update-undefined-is-noop` rule,
 * 2026-11-03). Opting back in kept the opt-out expiry, so the record read as
 * expired and the `expiresAt` TTL index deleted it, opt-in and all; opting out
 * again kept the old opt-in date on a number that is opted out.
 *
 * No HTTP route reaches these methods (SmsNotificationService calls them), so
 * this drives the real service against a real replica set.
 */

import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model } from 'mongoose';

import { requireMongoTestUri } from '../../../../test/helpers/mongo-test-uri';
import { PhoneNumberService } from '../../../common/services/phone-number.service';
import {
  OptOutAudit,
  OptOutAuditSchema,
  type OptOutAuditDocument,
} from '../../schemas/opt-out-audit.schema';
import {
  OptOutRecord,
  OptOutRecordSchema,
  type OptOutRecordDocument,
} from '../../schemas/opt-out-record.schema';
import { OptOutManagerService } from '../opt-out-manager.service';
import { PhoneValidatorService } from '../phone-validator.service';

const MONGO_URI = requireMongoTestUri();
const PHONE = '+21620123456';
const OTHER_PHONE = '+21698765432';

describe('OptOutManagerService opt-out / opt-in dates (real MongoDB)', () => {
  let connection: Connection;
  let records: Model<OptOutRecordDocument>;
  let service: OptOutManagerService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `opt_out_manager_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    records = connection.model(
      OptOutRecord.name,
      OptOutRecordSchema,
    ) as unknown as Model<OptOutRecordDocument>;
    const audits = connection.model(
      OptOutAudit.name,
      OptOutAuditSchema,
    ) as unknown as Model<OptOutAuditDocument>;

    const moduleRef = await Test.createTestingModule({
      providers: [
        OptOutManagerService,
        PhoneValidatorService,
        PhoneNumberService,
        { provide: getModelToken(OptOutRecord.name), useValue: records },
        { provide: getModelToken(OptOutAudit.name), useValue: audits },
        { provide: ConfigService, useValue: new ConfigService({}) },
        { provide: EventEmitter2, useValue: new EventEmitter2() },
      ],
    }).compile();
    service = moduleRef.get(OptOutManagerService);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await records.deleteMany({});
  });

  const raw = async () => {
    const doc = await records.collection.findOne({ phoneNumber: PHONE });
    return doc;
  };

  it('opting out stores an expiry; opting back in removes it', async () => {
    await service.handleOptOut({ phoneNumber: PHONE, source: 'test' });
    expect((await raw())?.['expiresAt']).toBeInstanceOf(Date);

    await service.handleOptIn({ phoneNumber: PHONE, source: 'test' });

    const doc = await raw();
    expect(doc?.['isOptedOut']).toBe(false);
    expect(doc?.['isVerified']).toBe(true);
    expect(doc?.['optedInAt']).toBeInstanceOf(Date);
    expect(doc).not.toHaveProperty('expiresAt');
  });

  it('refuses an opt-out the schema would not accept, and stores nothing', async () => {
    await expect(
      service.handleOptOut({ phoneNumber: PHONE, source: 'test', scope: 'everything' as never }),
    ).rejects.toThrow();
    expect(await records.countDocuments({})).toBe(0);
  });

  it('opting out again removes the earlier opt-in date, and touches no other number', async () => {
    await service.handleOptOut({ phoneNumber: OTHER_PHONE, source: 'test' });
    const other = await records.collection.findOne({ phoneNumber: OTHER_PHONE });
    await service.handleOptOut({ phoneNumber: PHONE, source: 'test' });
    await service.handleOptIn({ phoneNumber: PHONE, source: 'test' });
    expect((await raw())?.['optedInAt']).toBeInstanceOf(Date);

    await service.handleOptOut({ phoneNumber: PHONE, source: 'test' });

    const doc = await raw();
    expect(doc?.['isOptedOut']).toBe(true);
    expect(doc).not.toHaveProperty('optedInAt');
    expect(doc?.['expiresAt']).toBeInstanceOf(Date);
    expect(await records.countDocuments({})).toBe(2);
    expect(await records.collection.findOne({ phoneNumber: OTHER_PHONE })).toEqual(other);
  });
});
