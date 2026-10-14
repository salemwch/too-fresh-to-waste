/**
 * Failed merchant payouts, against a real MongoDB replica set.
 *
 * A transfer that fails marks its ledger entries FAILED and schedules a retry
 * for the next day. The nightly retry job must then pay exactly those entries.
 * It used to select FAILED entries, hand the merchant to the weekly payout
 * path, and that path only reads PENDING_SETTLEMENT - so a failed payout was
 * never paid, by the retry or by any later weekly batch.
 *
 * The bank transfer is the one external boundary and is replaced per test;
 * every ledger read and write runs against the real collection.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { AppLoggerService } from '../../common/services/logger.service';
import type { UserDocument } from '../../users/schemas/user.schema';
import type { BankTransferParams, TransferResult } from '../dto/create-ledger.dto';
import {
  LedgerStatus,
  MerchantPayoutLedgerSchema,
  type MerchantPayoutLedgerDocument,
} from '../schemas/merchant-payout-ledger.schema';
import { PayoutService } from '../services/payout.service';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;

type Transfer = (params: BankTransferParams) => Promise<TransferResult>;

const succeeds: Transfer = async params => {
  const result = await Promise.resolve({
    success: true,
    transferRef: `TXF-${params.batchId}`,
    timestamp: new Date(),
  });
  return result;
};

const fails: Transfer = async () => {
  const result = await Promise.resolve({
    success: false,
    error: 'bank unavailable',
    timestamp: new Date(),
  });
  return result;
};

describe('PayoutService failed payout retry - against a real MongoDB replica set', () => {
  let connection: Connection;
  let ledgerModel: Model<MerchantPayoutLedgerDocument>;
  let service: PayoutService;
  let transfer: jest.Mock<ReturnType<Transfer>, Parameters<Transfer>>;

  const entry = async (
    merchantId: Types.ObjectId,
    fields: Record<string, unknown> = {},
  ): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await ledgerModel.collection.insertOne({
      _id: id,
      merchantId,
      merchantName: 'Boulangerie Test',
      merchantEmail: 'merchant@example.com',
      orderId: new Types.ObjectId(),
      paymentId: new Types.ObjectId(),
      establishmentId: new Types.ObjectId(),
      orderTotal: 10,
      merchantAmount: 8.1,
      platformFee: 1.9,
      currency: 'TND',
      status: LedgerStatus.PENDING_SETTLEMENT,
      earnedAt: new Date(),
      retryCount: 0,
      ...fields,
    } as never);
    return id;
  };

  /** An entry whose first transfer failed and whose retry is due now. */
  const failedDue = async (merchantId: Types.ObjectId, fields: Record<string, unknown> = {}) => {
    const id = await entry(merchantId, {
      status: LedgerStatus.FAILED,
      retryCount: 1,
      lastError: 'bank unavailable',
      nextRetryAt: new Date(Date.now() - 60_000),
      batchId: 'BATCH-original',
      ...fields,
    });
    return id;
  };

  const read = async (id: Types.ObjectId) => {
    const doc = await ledgerModel.findById(id).lean();
    return doc;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `payout_retry_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    ledgerModel = connection.model(
      'MerchantPayoutLedger',
      MerchantPayoutLedgerSchema,
    ) as unknown as Model<MerchantPayoutLedgerDocument>;
    await ledgerModel.syncIndexes();
  }, 60_000);

  beforeEach(async () => {
    // The retry job reads the whole collection, so each test starts from an empty one.
    await ledgerModel.deleteMany({});
    const appLogger = { log: jest.fn(), error: jest.fn() } as unknown as AppLoggerService;
    service = new PayoutService(ledgerModel, {} as Model<UserDocument>, appLogger);
    transfer = jest.fn(succeeds);
    Object.assign(service, { executeBankTransfer: transfer });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('pays the failed entries that are due, in the retry batch', async () => {
    const merchant = new Types.ObjectId();
    const first = await failedDue(merchant);
    const second = await failedDue(merchant, { merchantAmount: 4.05 });

    const results = await service.retryFailedPayouts('RETRY-1');

    expect(results).toEqual([
      expect.objectContaining({
        merchantId: merchant.toString(),
        success: true,
        totalAmount: 12.15,
        entryCount: 2,
        transferRef: 'TXF-RETRY-1',
      }),
    ]);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer).toHaveBeenCalledWith(
      expect.objectContaining({ merchantId: merchant.toString(), amount: 12.15 }),
    );
    for (const id of [first, second]) {
      const doc = await read(id);
      expect(doc).toMatchObject({
        status: LedgerStatus.PAID_OUT,
        batchId: 'RETRY-1',
        transferRef: 'TXF-RETRY-1',
        retryCount: 1,
      });
      expect(doc?.paidOutAt).toBeInstanceOf(Date);
      // Paid: nothing is scheduled for it any more.
      expect(doc?.nextRetryAt).toBeUndefined();
    }
  });

  it('leaves a failed entry whose retry is not due yet', async () => {
    const merchant = new Types.ObjectId();
    const later = await failedDue(merchant, { nextRetryAt: new Date(Date.now() + DAY_MS) });

    const results = await service.retryFailedPayouts('RETRY-2');

    expect(results).toEqual([]);
    expect(transfer).not.toHaveBeenCalled();
    expect(await read(later)).toMatchObject({ status: LedgerStatus.FAILED, retryCount: 1 });
  });

  it('stops after three failed attempts', async () => {
    const merchant = new Types.ObjectId();
    const exhausted = await failedDue(merchant, { retryCount: 3 });

    const results = await service.retryFailedPayouts('RETRY-3');

    expect(results).toEqual([]);
    expect(transfer).not.toHaveBeenCalled();
    expect(await read(exhausted)).toMatchObject({ status: LedgerStatus.FAILED, retryCount: 3 });
  });

  it('counts a retry that fails again and schedules the next one', async () => {
    transfer.mockImplementation(fails);
    const merchant = new Types.ObjectId();
    const id = await failedDue(merchant);
    const before = Date.now();

    const results = await service.retryFailedPayouts('RETRY-4');

    expect(results).toEqual([
      expect.objectContaining({ success: false, error: 'bank unavailable', entryCount: 1 }),
    ]);
    const doc = await read(id);
    expect(doc).toMatchObject({ status: LedgerStatus.FAILED, retryCount: 2 });
    expect(doc?.nextRetryAt?.getTime()).toBeGreaterThanOrEqual(before + DAY_MS);
    expect(doc?.paidOutAt).toBeUndefined();
  });

  it('pays only the due entries of a merchant, never its unsettled or paid ones', async () => {
    const merchant = new Types.ObjectId();
    const due = await failedDue(merchant);
    const notDue = await failedDue(merchant, { nextRetryAt: new Date(Date.now() + DAY_MS) });
    const exhausted = await failedDue(merchant, { retryCount: 3 });
    const unsettled = await entry(merchant);
    const paid = await entry(merchant, {
      status: LedgerStatus.PAID_OUT,
      batchId: 'BATCH-earlier',
      transferRef: 'TXF-earlier',
    });

    const results = await service.retryFailedPayouts('RETRY-5');

    expect(results).toEqual([expect.objectContaining({ success: true, entryCount: 1 })]);
    expect(transfer).toHaveBeenCalledWith(expect.objectContaining({ amount: 8.1 }));
    expect(await read(due)).toMatchObject({ status: LedgerStatus.PAID_OUT, batchId: 'RETRY-5' });
    expect(await read(notDue)).toMatchObject({ status: LedgerStatus.FAILED });
    expect(await read(exhausted)).toMatchObject({ status: LedgerStatus.FAILED });
    // Unsettled earnings wait for the weekly batch, which owns them.
    expect(await read(unsettled)).toMatchObject({ status: LedgerStatus.PENDING_SETTLEMENT });
    expect(await read(paid)).toMatchObject({
      batchId: 'BATCH-earlier',
      transferRef: 'TXF-earlier',
    });
  });

  it('pays each merchant separately', async () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    await failedDue(a);
    await failedDue(b, { merchantAmount: 2 });

    const results = await service.retryFailedPayouts('RETRY-6');

    expect(results).toHaveLength(2);
    expect(transfer).toHaveBeenCalledTimes(2);
    const amounts = transfer.mock.calls.map(([p]) => [p.merchantId, p.amount]);
    expect(amounts).toEqual(
      expect.arrayContaining([
        [a.toString(), 8.1],
        [b.toString(), 2],
      ]),
    );
  });

  it('pays a failed payout once, however many times the retry runs', async () => {
    const merchant = new Types.ObjectId();
    await failedDue(merchant);

    await service.retryFailedPayouts('RETRY-7a');
    const again = await service.retryFailedPayouts('RETRY-7b');

    expect(again).toEqual([]);
    expect(transfer).toHaveBeenCalledTimes(1);
  });

  it('leaves failed entries to the retry, so the weekly batch does not pay them', async () => {
    const merchant = new Types.ObjectId();
    const failed = await failedDue(merchant);
    const unsettled = await entry(merchant);

    const result = await service.processMerchantPayout(merchant.toString(), 'BATCH-weekly');

    expect(result).toMatchObject({ success: true, entryCount: 1, totalAmount: 8.1 });
    expect(await read(failed)).toMatchObject({ status: LedgerStatus.FAILED });
    expect(await read(unsettled)).toMatchObject({
      status: LedgerStatus.PAID_OUT,
      batchId: 'BATCH-weekly',
    });
  });

  it('a weekly transfer that fails schedules the entries for retry', async () => {
    transfer.mockImplementation(fails);
    const merchant = new Types.ObjectId();
    const unsettled = await entry(merchant);

    const result = await service.processMerchantPayout(merchant.toString(), 'BATCH-weekly');

    expect(result).toMatchObject({ success: false, entryCount: 1 });
    expect(await read(unsettled)).toMatchObject({
      status: LedgerStatus.FAILED,
      retryCount: 1,
      lastError: 'bank unavailable',
    });
  });

  it('makes the last allowed attempt, at two failures', async () => {
    const merchant = new Types.ObjectId();
    const last = await failedDue(merchant, { retryCount: 2 });

    const results = await service.retryFailedPayouts('RETRY-last');

    expect(results).toEqual([expect.objectContaining({ success: true })]);
    expect(await read(last)).toMatchObject({ status: LedgerStatus.PAID_OUT });
  });

  it('counts a transfer that throws as a failed attempt', async () => {
    transfer.mockImplementation(async () => {
      await Promise.resolve();
      throw new Error('connection reset');
    });
    const merchant = new Types.ObjectId();
    const id = await failedDue(merchant);

    const results = await service.retryFailedPayouts('RETRY-throw');

    expect(results).toEqual([
      expect.objectContaining({ success: false, error: 'connection reset' }),
    ]);
    expect(await read(id)).toMatchObject({
      status: LedgerStatus.FAILED,
      retryCount: 2,
      lastError: 'connection reset',
    });
  });

  it('keeps retrying the other merchants when one fails unexpectedly', async () => {
    const broken = new Types.ObjectId();
    const healthy = new Types.ObjectId();
    await failedDue(broken);
    const healthyEntry = await failedDue(healthy);
    const realFind = ledgerModel.find.bind(ledgerModel);
    const find = jest.spyOn(ledgerModel, 'find').mockImplementation(((filter: {
      merchantId?: Types.ObjectId;
    }) => {
      if (filter.merchantId?.equals(broken)) {
        throw new Error('read failed');
      }
      return realFind(filter);
    }) as never);

    try {
      const results = await service.retryFailedPayouts('RETRY-isolated');

      expect(results).toHaveLength(2);
      expect(results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ merchantId: broken.toString(), success: false }),
          expect.objectContaining({ merchantId: healthy.toString(), success: true }),
        ]),
      );
      expect(await read(healthyEntry)).toMatchObject({ status: LedgerStatus.PAID_OUT });
    } finally {
      find.mockRestore();
    }
  });

  it('leaves an entry another run paid during the transfer as that run left it', async () => {
    const merchant = new Types.ObjectId();
    const id = await failedDue(merchant);
    // Between this run's read and its write, another run pays the entry.
    transfer.mockImplementation(async params => {
      await ledgerModel.updateOne(
        { _id: id },
        {
          $set: { status: LedgerStatus.PAID_OUT, batchId: 'BATCH-other', transferRef: 'TXF-other' },
        },
      );
      const failed = await fails(params);
      return failed;
    });

    await service.retryFailedPayouts('RETRY-raced');

    expect(await read(id)).toMatchObject({
      status: LedgerStatus.PAID_OUT,
      batchId: 'BATCH-other',
      transferRef: 'TXF-other',
      retryCount: 1,
    });
  });
});
